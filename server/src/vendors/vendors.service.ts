import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Vendor, VendorCategoryKey, VendorDetails, VendorStatus } from '../planner/planner-state.entity';
import { VENDOR_CATEGORIES, VENDOR_STATUS_ORDER } from './vendor-schema';
import { VendorEntity } from './vendor.entity';

const VALID_CATEGORIES = new Set<string>(VENDOR_CATEGORIES.map(category => category.key));
const VALID_STATUSES = new Set<string>(VENDOR_STATUS_ORDER);

@Injectable()
export class VendorsService {
  constructor(
    @InjectRepository(VendorEntity)
    private readonly vendorsRepository: Repository<VendorEntity>,
  ) {}

  async findAll(): Promise<Vendor[]> {
    const vendors = await this.vendorsRepository.find({
      order: { category: 'ASC', name: 'ASC' },
    });
    return vendors.map(vendor => this.mapVendor(vendor));
  }

  async create(input: Partial<Vendor>): Promise<Vendor[]> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BadRequestException('Données de prestataire invalides.');
    }
    if (typeof input.category !== 'string' || !input.category.trim() || !VALID_CATEGORIES.has(input.category)) {
      throw new BadRequestException('Catégorie de prestataire invalide ou manquante.');
    }
    await this.vendorsRepository.save(this.vendorsRepository.create(this.normalize(input)));
    return this.findAll();
  }

  async update(id: string, input: Partial<Vendor>): Promise<Vendor[]> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BadRequestException('Données de prestataire invalides.');
    }
    const vendor = await this.vendorsRepository.findOne({ where: { id } });
    if (!vendor) throw new NotFoundException('Vendor not found');
    Object.assign(vendor, this.normalize({ ...this.mapVendor(vendor), ...input }));
    await this.vendorsRepository.save(vendor);
    return this.findAll();
  }

  async delete(id: string): Promise<Vendor[]> {
    const result = await this.vendorsRepository.delete(id);
    if (!result.affected) throw new NotFoundException('Vendor not found');
    return this.findAll();
  }

  private parseNonNegativeAmount(value: unknown, label: string): number {
    if (value === undefined) return 0;
    if (
      typeof value === 'boolean'
      || value === null
      || typeof value === 'object'
      || (typeof value === 'string' && !value.trim())
    ) {
      throw new BadRequestException(`${label} invalide.`);
    }
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new BadRequestException(`${label} doit être un nombre positif ou nul.`);
    }
    return parsed;
  }

  private parseRating(value: unknown): number {
    if (value === undefined) return 0;
    if (
      typeof value === 'boolean'
      || value === null
      || typeof value === 'object'
      || (typeof value === 'string' && !value.trim())
    ) {
      throw new BadRequestException('La note doit être un entier entre 0 et 5.');
    }
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 5) {
      throw new BadRequestException('La note doit être un entier entre 0 et 5.');
    }
    return parsed;
  }

  private parseDetails(value: unknown): VendorDetails {
    if (value === undefined) return {};
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new BadRequestException('Les détails doivent être un objet.');
    }
    return value as VendorDetails;
  }

  private normalize(input: Partial<Vendor>): Partial<VendorEntity> {
    if (typeof input.category !== 'string' || !VALID_CATEGORIES.has(input.category)) {
      throw new BadRequestException('Catégorie de prestataire invalide.');
    }
    const status = input.status === undefined ? 'a-contacter' : input.status;
    if (typeof status !== 'string' || !VALID_STATUSES.has(status)) {
      throw new BadRequestException('Statut de prestataire invalide.');
    }
    return {
      category: input.category as VendorCategoryKey,
      name: String(input.name ?? '').trim(),
      contactName: String(input.contactName ?? '').trim(),
      phone: String(input.phone ?? '').trim(),
      email: String(input.email ?? '').trim(),
      website: String(input.website ?? '').trim(),
      instagram: String(input.instagram ?? '').trim(),
      address: String(input.address ?? '').trim(),
      priceEstimate: this.parseNonNegativeAmount(input.priceEstimate, 'Le prix estimé'),
      priceFinal: this.parseNonNegativeAmount(input.priceFinal, 'Le prix final'),
      depositAmount: this.parseNonNegativeAmount(input.depositAmount, "Le montant d'acompte"),
      depositPaid: Boolean(input.depositPaid),
      balanceDueDate: String(input.balanceDueDate ?? ''),
      status: status as VendorStatus,
      meetingDate: String(input.meetingDate ?? ''),
      contractSigned: Boolean(input.contractSigned),
      contractUrl: String(input.contractUrl ?? '').trim(),
      rating: this.parseRating(input.rating),
      notes: String(input.notes ?? ''),
      details: this.parseDetails(input.details),
    };
  }

  private mapVendor(vendor: VendorEntity): Vendor {
    return {
      id: vendor.id,
      category: vendor.category,
      name: vendor.name,
      contactName: vendor.contactName,
      phone: vendor.phone,
      email: vendor.email,
      website: vendor.website,
      instagram: vendor.instagram,
      address: vendor.address,
      priceEstimate: Number(vendor.priceEstimate) || 0,
      priceFinal: Number(vendor.priceFinal) || 0,
      depositAmount: Number(vendor.depositAmount) || 0,
      depositPaid: vendor.depositPaid,
      balanceDueDate: vendor.balanceDueDate,
      status: vendor.status,
      meetingDate: vendor.meetingDate,
      contractSigned: vendor.contractSigned,
      contractUrl: vendor.contractUrl,
      rating: Number(vendor.rating) || 0,
      notes: vendor.notes,
      details: vendor.details ?? {},
    };
  }
}
