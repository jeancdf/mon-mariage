import { z } from 'zod';
import type { Vendor, VendorCategoryKey, VendorStatus } from '../../planner/planner-state.entity';
import {
  getVendorCategoryDef, validateVendorDetails, VENDOR_CATEGORIES, VENDOR_STATUS_OPTIONS, VENDOR_STATUS_ORDER,
} from '../../vendors/vendor-schema';
import type { McpCallContext, McpToolDefinition, McpToolDeps } from './tool.types';
import { McpToolError, newIdsAfter, paginate, zCursor, zDate, zEuros, zId, zLimit, zText } from './tool-helpers';

const categoryKeys = VENDOR_CATEGORIES.map(category => category.key) as [VendorCategoryKey, ...VendorCategoryKey[]];
const statusKeys = VENDOR_STATUS_OPTIONS.map(status => status.value) as [VendorStatus, ...VendorStatus[]];

const zCategory = z.enum(categoryKeys);
const zStatus = z.enum(statusKeys);
const zHttpsUrl = z.string().trim().max(500).refine(
  value => value === '' || /^https:\/\/[^\s]+$/i.test(value),
  'URL https attendue (ou chaîne vide pour effacer)',
);
const zEmail = z.string().trim().max(200).refine(
  value => value === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
  'adresse e-mail invalide',
);
const isRealMeeting = (value: string): boolean => {
  if (value === '') return true;
  const match = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(value);
  if (!match || !zDate.safeParse(match[1]).success) return false;
  if (match[2] === undefined) return true;
  return Number(match[2]) <= 23 && Number(match[3]) <= 59;
};
const zMeeting = z.string().trim().refine(
  isRealMeeting,
  'date AAAA-MM-JJ ou AAAA-MM-JJTHH:MM attendue (ou chaîne vide pour effacer)',
);
const zOptionalDate = zDate.or(z.literal(''));
const zDetails = z.record(z.string().max(60), z.union([z.string().max(2000), z.number().min(0).max(10_000_000), z.boolean()]));

const vendorShape = {
  name: zText(200).min(1),
  contact_name: zText(200),
  phone: zText(60),
  email: zEmail,
  website: zText(300),
  instagram: zText(100),
  address: zText(300),
  price_estimate: zEuros,
  price_final: zEuros,
  deposit_amount: zEuros,
  deposit_paid: z.boolean(),
  balance_due_date: zOptionalDate,
  status: zStatus,
  meeting_date: zMeeting,
  contract_signed: z.boolean(),
  contract_url: zHttpsUrl,
  rating: z.number().int().min(0).max(5),
  notes: z.string().max(5000),
  details: zDetails,
};

type VendorFieldKey = keyof typeof vendorShape;

const FIELD_MAP: Record<Exclude<VendorFieldKey, 'details'>, keyof Vendor> = {
  name: 'name', contact_name: 'contactName', phone: 'phone', email: 'email', website: 'website',
  instagram: 'instagram', address: 'address', price_estimate: 'priceEstimate', price_final: 'priceFinal',
  deposit_amount: 'depositAmount', deposit_paid: 'depositPaid', balance_due_date: 'balanceDueDate',
  status: 'status', meeting_date: 'meetingDate', contract_signed: 'contractSigned', contract_url: 'contractUrl',
  rating: 'rating', notes: 'notes',
};

const toVendorFields = (args: Partial<Record<VendorFieldKey, unknown>>): Partial<Vendor> => {
  const out: Record<string, unknown> = {};
  for (const [snake, camel] of Object.entries(FIELD_MAP)) {
    const value = args[snake as VendorFieldKey];
    if (value !== undefined) out[camel] = value;
  }
  return out as Partial<Vendor>;
};

const compact = (vendor: Vendor) => ({
  id: vendor.id,
  category: vendor.category,
  name: vendor.name,
  status: vendor.status,
  price_estimate: vendor.priceEstimate,
  price_final: vendor.priceFinal,
  deposit_amount: vendor.depositAmount,
  deposit_paid: vendor.depositPaid,
  balance_due_date: vendor.balanceDueDate || null,
  meeting_date: vendor.meetingDate || null,
  contract_signed: vendor.contractSigned,
  rating: vendor.rating,
});

const full = (vendor: Vendor) => ({
  id: vendor.id,
  category: vendor.category,
  name: vendor.name,
  contact_name: vendor.contactName,
  phone: vendor.phone,
  email: vendor.email,
  website: vendor.website,
  instagram: vendor.instagram,
  address: vendor.address,
  price_estimate: vendor.priceEstimate,
  price_final: vendor.priceFinal,
  deposit_amount: vendor.depositAmount,
  deposit_paid: vendor.depositPaid,
  balance_due_date: vendor.balanceDueDate || null,
  status: vendor.status,
  meeting_date: vendor.meetingDate || null,
  contract_signed: vendor.contractSigned,
  contract_url: vendor.contractUrl,
  rating: vendor.rating,
  notes: vendor.notes,
  details: vendor.details,
});

const normalize = (value: string): string =>
  value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const checkDetails = (category: string, details: Record<string, unknown>) => {
  const errors = validateVendorDetails(category, details);
  if (errors.length) throw new McpToolError(`Détails invalides : ${errors.join(' ')}`);
};

const statusIndex = (status: VendorStatus): number => VENDOR_STATUS_ORDER.indexOf(status);

export const vendorsTools = (deps: McpToolDeps): McpToolDefinition[] => {
  const find = async (vendorId: string): Promise<{ vendor: Vendor; all: Vendor[] }> => {
    const all = await deps.vendors.findAll();
    const vendor = all.find(candidate => candidate.id === vendorId);
    if (!vendor) throw new McpToolError('Prestataire introuvable.');
    return { vendor, all };
  };

  const warnings = (vendor: Vendor): string[] => {
    const out: string[] = [];
    if (vendor.status === 'acompte-paye' && !(vendor.depositAmount > 0)) {
      out.push("Attention : statut « Acompte payé » sans montant d'acompte renseigné.");
    }
    return out;
  };

  const save = async (ctx: McpCallContext, before: Vendor, next: Vendor, effects: string[]) => {
    const after = (await deps.vendors.update(before.id, next)).find(candidate => candidate.id === before.id);
    if (!after) throw new McpToolError('Prestataire introuvable après mise à jour.');
    ctx.audit.entityIds.push(before.id);
    ctx.audit.before = full(before);
    ctx.audit.after = full(after);
    return { vendor: full(after), effects: [...effects, ...warnings(after)] };
  };

  return [
    {
      name: 'vendors_list_categories',
      title: 'Catégories de prestataires',
      description: "Liste les catégories de prestataires, les statuts possibles (dans l'ordre du parcours) et, par catégorie, les champs `details` acceptés (clé, type, options). À consulter avant vendors_create ou vendors_update avec `details`.",
      toolset: 'vendors',
      mode: 'R',
      access: [{ section: 'vendors', level: 'view' }],
      idempotent: true,
      input: z.object({}).strict(),
      handler: async () => ({
        statuses: VENDOR_STATUS_OPTIONS,
        categories: VENDOR_CATEGORIES.map(category => ({
          key: category.key,
          label: category.label,
          details: category.fields.map(field => ({
            key: field.key, label: field.label, type: field.type,
            ...(field.options ? { options: field.options.map(option => option.value) } : {}),
            ...(field.hint ? { hint: field.hint } : {}),
          })),
        })),
      }),
    },
    {
      name: 'vendors_list',
      title: 'Liste des prestataires',
      description: "Liste compacte des prestataires (prix, acompte, statut, rendez-vous), filtrable par catégorie, statut ou texte (nom, contact). Utilisez vendors_get pour la fiche complète.",
      toolset: 'vendors',
      mode: 'R',
      access: [{ section: 'vendors', level: 'view' }],
      idempotent: true,
      input: z.object({
        category: zCategory.optional(),
        status: zStatus.optional(),
        text: zText(100).optional(),
        limit: zLimit,
        cursor: zCursor,
      }).strict(),
      handler: async args => {
        const needle = args.text ? normalize(args.text) : '';
        const vendors = (await deps.vendors.findAll()).filter(vendor =>
          (!args.category || vendor.category === args.category)
          && (!args.status || vendor.status === args.status)
          && (!needle || normalize(`${vendor.name} ${vendor.contactName}`).includes(needle)));
        const page = paginate(vendors, args.limit, args.cursor);
        return { vendors: page.items.map(compact), total: page.total, next_cursor: page.next_cursor };
      },
    },
    {
      name: 'vendors_get',
      title: 'Fiche prestataire',
      description: 'Renvoie la fiche complète d\'un prestataire (coordonnées, prix, acompte, contrat, notes, détails propres à la catégorie).',
      toolset: 'vendors',
      mode: 'R',
      access: [{ section: 'vendors', level: 'view' }],
      idempotent: true,
      input: z.object({ vendor_id: zId }).strict(),
      handler: async args => full((await find(args.vendor_id)).vendor),
    },
    {
      name: 'vendors_create',
      title: 'Créer un prestataire',
      description: "Crée un prestataire dans une catégorie (statut par défaut : a-contacter). `details` est validé contre le schéma de la catégorie (voir vendors_list_categories). Les montants doivent être positifs ou nuls ; contract_url en https uniquement. Ensuite : vendors_set_status ou vendors_record_deposit.",
      toolset: 'vendors',
      mode: 'W',
      access: [{ section: 'vendors', level: 'edit' }],
      idempotencyKey: true,
      input: z.object({
        category: zCategory,
        name: vendorShape.name,
        contact_name: vendorShape.contact_name.optional(),
        phone: vendorShape.phone.optional(),
        email: vendorShape.email.optional(),
        website: vendorShape.website.optional(),
        instagram: vendorShape.instagram.optional(),
        address: vendorShape.address.optional(),
        price_estimate: vendorShape.price_estimate.optional(),
        price_final: vendorShape.price_final.optional(),
        deposit_amount: vendorShape.deposit_amount.optional(),
        deposit_paid: vendorShape.deposit_paid.optional(),
        balance_due_date: vendorShape.balance_due_date.optional(),
        status: vendorShape.status.optional(),
        meeting_date: vendorShape.meeting_date.optional(),
        contract_signed: vendorShape.contract_signed.optional(),
        contract_url: vendorShape.contract_url.optional(),
        rating: vendorShape.rating.optional(),
        notes: vendorShape.notes.optional(),
        details: vendorShape.details.optional(),
      }).strict(),
      handler: async (args, ctx) => {
        if (args.details) checkDetails(args.category, args.details);
        const before = await deps.vendors.findAll();
        const after = await deps.vendors.create({ category: args.category, ...toVendorFields(args), details: args.details ?? {} });
        const createdIds = new Set(newIdsAfter(before, after));
        const created = after.find(vendor => createdIds.has(vendor.id) && vendor.category === args.category && vendor.name === args.name.trim())
          ?? after.find(vendor => createdIds.has(vendor.id));
        if (!created) throw new McpToolError('Le prestataire créé est introuvable.');
        ctx.audit.entityIds.push(created.id);
        ctx.audit.after = full(created);
        return { vendor: full(created), effects: warnings(created) };
      },
    },
    {
      name: 'vendors_update',
      title: 'Modifier un prestataire',
      description: "Modifie les champs fournis dans `patch` (les autres sont conservés ; `details` est fusionné clé par clé avec les détails existants). La catégorie ne peut pas être changée. Pour effacer un champ texte, envoyez une chaîne vide. Pour un changement de statut ou un acompte, préférez vendors_set_status / vendors_record_deposit.",
      toolset: 'vendors',
      mode: 'W',
      access: [{ section: 'vendors', level: 'edit' }],
      idempotent: true,
      input: z.object({
        vendor_id: zId,
        patch: z.object({
          name: vendorShape.name.optional(),
          contact_name: vendorShape.contact_name.optional(),
          phone: vendorShape.phone.optional(),
          email: vendorShape.email.optional(),
          website: vendorShape.website.optional(),
          instagram: vendorShape.instagram.optional(),
          address: vendorShape.address.optional(),
          price_estimate: vendorShape.price_estimate.optional(),
          price_final: vendorShape.price_final.optional(),
          deposit_amount: vendorShape.deposit_amount.optional(),
          deposit_paid: vendorShape.deposit_paid.optional(),
          balance_due_date: vendorShape.balance_due_date.optional(),
          status: vendorShape.status.optional(),
          meeting_date: vendorShape.meeting_date.optional(),
          contract_signed: vendorShape.contract_signed.optional(),
          contract_url: vendorShape.contract_url.optional(),
          rating: vendorShape.rating.optional(),
          notes: vendorShape.notes.optional(),
          details: vendorShape.details.optional(),
        }).strict(),
      }).strict(),
      handler: async (args, ctx) => {
        if (Object.values(args.patch).every(value => value === undefined)) throw new McpToolError('Le patch est vide : indiquez au moins un champ à modifier.');
        const { vendor } = await find(args.vendor_id);
        if (args.patch.details) checkDetails(vendor.category, args.patch.details);
        const next: Vendor = {
          ...vendor,
          ...toVendorFields(args.patch),
          details: { ...vendor.details, ...(args.patch.details ?? {}) },
        };
        return save(ctx, vendor, next, ['Prestataire mis à jour.']);
      },
    },
    {
      name: 'vendors_set_status',
      title: 'Changer le statut',
      description: "Change le statut d'un prestataire (a-contacter, contacte, devis-demande, devis-recu, reserve, acompte-paye, solde-paye, ecarte). Ne modifie aucun montant.",
      toolset: 'vendors',
      mode: 'W',
      access: [{ section: 'vendors', level: 'edit' }],
      idempotent: true,
      input: z.object({ vendor_id: zId, status: zStatus }).strict(),
      handler: async (args, ctx) => {
        const { vendor } = await find(args.vendor_id);
        return save(ctx, vendor, { ...vendor, status: args.status }, [`Statut : ${vendor.status} → ${args.status}.`]);
      },
    },
    {
      name: 'vendors_record_deposit',
      title: 'Enregistrer un acompte',
      description: "Renseigne le montant de l'acompte d'un prestataire et s'il est payé (par défaut oui). Si l'acompte est payé et que le statut est antérieur à acompte-paye (hors écarté), le statut passe à acompte-paye. `date` (date de paiement) est ajoutée aux notes du prestataire.",
      toolset: 'vendors',
      mode: 'W',
      access: [{ section: 'vendors', level: 'edit' }, { section: 'budget', level: 'edit' }],
      idempotent: true,
      input: z.object({
        vendor_id: zId,
        amount: zEuros,
        paid: z.boolean().default(true),
        date: zDate.optional(),
      }).strict(),
      handler: async (args, ctx) => {
        const { vendor } = await find(args.vendor_id);
        const next: Vendor = { ...vendor, depositAmount: args.amount, depositPaid: args.paid };
        const effects = [`Acompte : ${args.amount} € (${args.paid ? 'payé' : 'non payé'}).`];
        if (args.paid && vendor.status !== 'ecarte' && statusIndex(vendor.status) < statusIndex('acompte-paye')) {
          next.status = 'acompte-paye';
          effects.push(`Statut passé de ${vendor.status} à acompte-paye.`);
        }
        if (args.paid && args.date) {
          const line = `Acompte de ${args.amount} € payé le ${args.date}.`;
          const existingLines = vendor.notes ? vendor.notes.split(/\r?\n/) : [];
          if (!existingLines.includes(line)) {
            next.notes = vendor.notes ? `${vendor.notes}\n${line}` : line;
            effects.push('Date de paiement ajoutée aux notes.');
          }
        }
        return save(ctx, vendor, next, effects);
      },
    },
    {
      name: 'vendors_delete',
      title: 'Supprimer un prestataire',
      description: "Supprime définitivement un prestataire et sa fiche. Irréversible : si le but est seulement de l'écarter, utilisez plutôt vendors_set_status avec `ecarte`. Nécessite une confirmation en deux étapes.",
      toolset: 'vendors',
      mode: 'D',
      access: [{ section: 'vendors', level: 'edit' }],
      input: z.object({ vendor_id: zId }).strict(),
      preview: async args => {
        const { vendor } = await find(args.vendor_id);
        return {
          summary: `Supprimer définitivement le prestataire « ${vendor.name} » (${vendor.category}, statut ${vendor.status}). Pour le garder en historique, passez-le plutôt au statut « ecarte ».`,
          impact: {
            vendor: compact(vendor),
            has_notes: vendor.notes.trim() !== '',
            recommended_alternative: 'vendors_set_status avec status = ecarte',
          },
        };
      },
      handler: async (args, ctx) => {
        const { vendor } = await find(args.vendor_id);
        await deps.vendors.delete(args.vendor_id);
        ctx.audit.entityIds.push(vendor.id);
        ctx.audit.before = full(vendor);
        return { deleted: vendor.id, effects: [`Prestataire « ${vendor.name} » supprimé.`] };
      },
    },
    {
      name: 'vendors_compare',
      title: 'Comparer les prestataires',
      description: "Tableau comparatif des prestataires d'une catégorie : prix (final sinon estimé), statut, note, prestations incluses (détails booléens activés) et autres détails renseignés. Triés par prix croissant. Les prestataires écartés sont inclus avec leur statut.",
      toolset: 'vendors',
      mode: 'R',
      access: [{ section: 'vendors', level: 'view' }],
      idempotent: true,
      input: z.object({ category: zCategory }).strict(),
      handler: async args => {
        const def = getVendorCategoryDef(args.category);
        const vendors = (await deps.vendors.findAll()).filter(vendor => vendor.category === args.category);
        const rows = vendors.map(vendor => {
          const included: string[] = [];
          const other: Record<string, string | number> = {};
          for (const field of def?.fields ?? []) {
            const value = vendor.details?.[field.key];
            if (field.type === 'boolean') {
              if (value === true) included.push(field.label);
            } else if (value !== undefined && value !== '' && value !== 0) {
              other[field.label] = field.type === 'select'
                ? (field.options?.find(option => option.value === value)?.label ?? String(value))
                : (value as string | number);
            }
          }
          const price = vendor.priceFinal > 0 ? vendor.priceFinal : vendor.priceEstimate;
          return {
            id: vendor.id,
            name: vendor.name,
            status: vendor.status,
            price,
            price_is_final: vendor.priceFinal > 0,
            deposit_amount: vendor.depositAmount,
            rating: vendor.rating,
            included,
            details: other,
          };
        }).sort((a, b) => (a.price || Infinity) - (b.price || Infinity));
        return { category: args.category, label: def?.label, count: rows.length, vendors: rows };
      },
    },
  ];
};
