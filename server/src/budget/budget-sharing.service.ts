import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BudgetItemEntity } from './budget-item.entity';
import { BudgetPaymentEntity } from './budget-payment.entity';
import { BudgetSettingsEntity } from './budget-settings.entity';

export const BUDGET_PAYERS = ['couple', 'famille-moi', 'famille-elle'] as const;
export type BudgetPayer = typeof BUDGET_PAYERS[number];
export type BudgetPaymentKind = 'expense' | 'reimbursement';

export interface BudgetPayment {
  id: string;
  kind: BudgetPaymentKind;
  payer: BudgetPayer;
  recipient: BudgetPayer | null;
  itemId: string | null;
  amount: number;
  date: string;
}

export interface BudgetSharing {
  coupleShare: number;
  targetBudget: number;
  payments: BudgetPayment[];
}

export type BudgetPaymentInput = Partial<Omit<BudgetPayment, 'id'>>;

const DEFAULT_COUPLE_SHARE = 15;
const SETTINGS_ID = 1;

@Injectable()
export class BudgetSharingService {
  constructor(
    @InjectRepository(BudgetPaymentEntity)
    private readonly paymentsRepository: Repository<BudgetPaymentEntity>,
    @InjectRepository(BudgetSettingsEntity)
    private readonly settingsRepository: Repository<BudgetSettingsEntity>,
    @InjectRepository(BudgetItemEntity)
    private readonly itemsRepository: Repository<BudgetItemEntity>,
  ) {}

  async find(): Promise<BudgetSharing> {
    const [settings, payments] = await Promise.all([
      this.settingsRepository.findOne({ where: { id: SETTINGS_ID } }),
      this.paymentsRepository.find({ order: { date: 'DESC', createdAt: 'DESC' } }),
    ]);
    return {
      coupleShare: settings ? Number(settings.coupleShare) : DEFAULT_COUPLE_SHARE,
      targetBudget: settings ? Number(settings.targetBudget) || 0 : 0,
      payments: payments.map(payment => this.mapPayment(payment)),
    };
  }

  async updateSettings(input: { coupleShare?: unknown; targetBudget?: unknown }): Promise<BudgetSharing> {
    this.requireObject(input, 'Réglages invalides.');
    const settings = await this.settingsRepository.findOne({ where: { id: SETTINGS_ID } })
      ?? this.settingsRepository.create({ id: SETTINGS_ID, coupleShare: DEFAULT_COUPLE_SHARE, targetBudget: 0 });
    if (input.coupleShare !== undefined) {
      const coupleShare = input.coupleShare;
      if (typeof coupleShare !== 'number' || !Number.isFinite(coupleShare) || coupleShare < 0 || coupleShare > 100) {
        throw new BadRequestException('La part des mariés doit être comprise entre 0 et 100 %.');
      }
      settings.coupleShare = coupleShare;
    }
    if (input.targetBudget !== undefined) {
      const targetBudget = input.targetBudget;
      if (typeof targetBudget !== 'number' || !Number.isFinite(targetBudget) || targetBudget < 0) {
        throw new BadRequestException('Le budget cible doit être un montant positif ou nul.');
      }
      settings.targetBudget = targetBudget;
    }
    await this.settingsRepository.save(settings);
    return this.find();
  }

  async createPayment(input: BudgetPaymentInput): Promise<BudgetSharing> {
    this.requireObject(input, 'Paiement invalide.');
    const payment = this.paymentsRepository.create({ kind: 'expense', recipient: null, itemId: null, date: '' });
    await this.apply(payment, input, true);
    await this.paymentsRepository.save(payment);
    return this.find();
  }

  async updatePayment(id: string, input: BudgetPaymentInput): Promise<BudgetSharing> {
    this.requireObject(input, 'Paiement invalide.');
    const payment = await this.paymentsRepository.findOne({ where: { id } });
    if (!payment) throw new NotFoundException('Paiement introuvable.');
    await this.apply(payment, input, false);
    await this.paymentsRepository.save(payment);
    return this.find();
  }

  async deletePayment(id: string): Promise<BudgetSharing> {
    const result = await this.paymentsRepository.delete(id);
    if (!result.affected) throw new NotFoundException('Paiement introuvable.');
    return this.find();
  }

  private async apply(payment: BudgetPaymentEntity, input: BudgetPaymentInput, creating: boolean): Promise<void> {
    if (creating || input.kind !== undefined) {
      if (input.kind !== 'expense' && input.kind !== 'reimbursement') {
        throw new BadRequestException('Type de paiement invalide.');
      }
      payment.kind = input.kind;
    }
    if (creating || input.payer !== undefined) payment.payer = this.parsePayer(input.payer);
    if (input.recipient !== undefined) {
      payment.recipient = input.recipient === null ? null : this.parsePayer(input.recipient);
    }
    if (input.itemId !== undefined) {
      if (input.itemId !== null && typeof input.itemId !== 'string') throw new BadRequestException('Dépense invalide.');
      payment.itemId = input.itemId || null;
    }
    if (creating || input.amount !== undefined) {
      const amount = input.amount;
      if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
        throw new BadRequestException('Le montant doit être supérieur à zéro.');
      }
      payment.amount = amount;
    }
    if (input.date !== undefined) {
      const date = String(input.date ?? '');
      if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequestException('Date invalide.');
      payment.date = date;
    }

    if (payment.kind === 'expense') {
      payment.recipient = null;
      if (!payment.itemId) throw new BadRequestException('Choisissez la dépense payée.');
      const item = await this.itemsRepository.findOne({ where: { id: payment.itemId } });
      if (!item) throw new BadRequestException('Dépense introuvable.');
    } else {
      payment.itemId = null;
      if (!payment.recipient) throw new BadRequestException('Choisissez qui reçoit le remboursement.');
      if (payment.recipient === payment.payer) {
        throw new BadRequestException('Le remboursement doit aller à une autre partie.');
      }
    }
  }

  private parsePayer(value: unknown): BudgetPayer {
    if (typeof value !== 'string' || !(BUDGET_PAYERS as readonly string[]).includes(value)) {
      throw new BadRequestException('Payeur invalide.');
    }
    return value as BudgetPayer;
  }

  private requireObject(input: unknown, message: string): void {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException(message);
  }

  private mapPayment(payment: BudgetPaymentEntity): BudgetPayment {
    return {
      id: payment.id,
      kind: payment.kind === 'reimbursement' ? 'reimbursement' : 'expense',
      payer: payment.payer as BudgetPayer,
      recipient: (payment.recipient as BudgetPayer | null) ?? null,
      itemId: payment.itemId ?? null,
      amount: Number(payment.amount) || 0,
      date: payment.date,
    };
  }
}
