import { generateAwb } from '../../common/normalize';
import { CourierRateCard } from '../../models/CourierRateCard';
import type { CourierCategory, ShipmentType } from '../../models/CourierBarcode';
import {
  calculateChargedWeightGrams,
  type BookShipmentInput,
  type BookShipmentResult,
  type CourierAdapter,
  type RateQuote,
  type RateQuoteInput,
} from './adapter';

export interface CarrierProfile {
  code: string;
  name: string;
  serviceName: string;
  mode: 'air' | 'surface';
  courierCategory: CourierCategory;
  availableShipmentTypes: ShipmentType[];
  useBarcodeInventory: boolean;
  awbPrefix: string;
  base500g: number;
  extra500g: number;
  codPercent: number;
  codMin: number;
  platformMarkupPercent: number;
  speedBonusDays: number;
  rating: number;
  features: string[];
}

export const DEFAULT_CARRIERS: CarrierProfile[] = [
  {
    code: 'speedx-air',
    name: 'Speed Express',
    serviceName: 'SpeedX Air Priority',
    mode: 'air',
    courierCategory: 'by_air',
    availableShipmentTypes: ['document', '1_5_kg', '1_kg'],
    useBarcodeInventory: true,
    awbPrefix: 'SXA',
    base500g: 68,
    extra500g: 36,
    codPercent: 0.018,
    codMin: 30,
    platformMarkupPercent: 10,
    speedBonusDays: -1,
    rating: 4.9,
    features: ['Live GPS Tracking', 'Priority Hub Sort', 'Instant NDR Call'],
  },
  {
    code: 'speedx-surface',
    name: 'Speed Express',
    serviceName: 'SpeedX Smart Surface',
    mode: 'surface',
    courierCategory: 'by_road',
    availableShipmentTypes: ['document', '1_5_kg', '1_kg'],
    useBarcodeInventory: true,
    awbPrefix: 'SXS',
    base500g: 42,
    extra500g: 22,
    codPercent: 0.016,
    codMin: 25,
    platformMarkupPercent: 8,
    speedBonusDays: 1,
    rating: 4.7,
    features: ['Best Value', 'WhatsApp Updates', 'Free Reattempt'],
  },
  {
    code: 'delhivery-surface',
    name: 'Delhivery',
    serviceName: 'Delhivery Surface',
    mode: 'surface',
    courierCategory: 'by_road',
    availableShipmentTypes: ['document', '1_5_kg', '1_kg'],
    useBarcodeInventory: true,
    awbPrefix: 'DLV',
    base500g: 46,
    extra500g: 25,
    codPercent: 0.02,
    codMin: 35,
    platformMarkupPercent: 10,
    speedBonusDays: 1,
    rating: 4.5,
    features: ['18,000+ Pincodes', 'Automated RTO Shield'],
  },
  {
    code: 'bluedart-air',
    name: 'Blue Dart',
    serviceName: 'Blue Dart Apex Air',
    mode: 'air',
    courierCategory: 'premium',
    availableShipmentTypes: ['document', '1_5_kg', '1_kg'],
    useBarcodeInventory: true,
    awbPrefix: 'BDX',
    base500g: 89,
    extra500g: 48,
    codPercent: 0.022,
    codMin: 40,
    platformMarkupPercent: 12,
    speedBonusDays: -1,
    rating: 4.8,
    features: ['Next-Day Metro', 'Dedicated Key Account', 'Tamper-Proof'],
  },
  {
    code: 'xpressbees-surface',
    name: 'Xpressbees',
    serviceName: 'Xpressbees Standard',
    mode: 'surface',
    courierCategory: 'by_road',
    availableShipmentTypes: ['document', '1_5_kg', '1_kg'],
    useBarcodeInventory: true,
    awbPrefix: 'XPB',
    base500g: 44,
    extra500g: 24,
    codPercent: 0.019,
    codMin: 30,
    platformMarkupPercent: 9,
    speedBonusDays: 2,
    rating: 4.4,
    features: ['Heavy Parcel Ready', 'PAN India COD'],
  },
];

async function getActiveCarriers(): Promise<CarrierProfile[]> {
  try {
    const dbCards = await CourierRateCard.find({ isActive: true }).sort({ base500g: 1 }).lean();
    if (dbCards.length > 0) {
      return dbCards.map((c) => ({
        code: c.courierCode,
        name: c.courierName,
        serviceName: c.serviceName,
        mode: c.mode,
        courierCategory:
          c.courierCategory ||
          (c.courierCode === 'bluedart-air'
            ? 'premium'
            : c.mode === 'air'
              ? 'by_air'
              : 'by_road'),
        availableShipmentTypes:
          Array.isArray(c.availableShipmentTypes) && c.availableShipmentTypes.length > 0
            ? c.availableShipmentTypes
            : ['document', '1_5_kg', '1_kg'],
        useBarcodeInventory: c.useBarcodeInventory !== false,
        awbPrefix: c.awbPrefix,
        base500g: c.base500g,
        extra500g: c.extra500g,
        codPercent: c.codPercent,
        codMin: c.codMin,
        platformMarkupPercent: c.platformMarkupPercent ?? 0,
        speedBonusDays: c.speedBonusDays,
        rating: c.rating,
        features: c.features,
      }));
    }
  } catch {
    // Fallback to defaults if DB query fails during early startup/tests
  }
  return DEFAULT_CARRIERS;
}

export async function ensureDefaultRateCards(): Promise<void> {
  const count = await CourierRateCard.countDocuments();
  if (count > 0) return;
  for (const c of DEFAULT_CARRIERS) {
    await CourierRateCard.updateOne(
      { courierCode: c.code },
      {
        $setOnInsert: {
          courierCode: c.code,
          courierName: c.name,
          serviceName: c.serviceName,
          mode: c.mode,
          courierCategory: c.courierCategory,
          availableShipmentTypes: c.availableShipmentTypes,
          useBarcodeInventory: c.useBarcodeInventory,
          awbPrefix: c.awbPrefix,
          base500g: c.base500g,
          extra500g: c.extra500g,
          codPercent: c.codPercent,
          codMin: c.codMin,
          platformMarkupPercent: c.platformMarkupPercent,
          speedBonusDays: c.speedBonusDays,
          rating: c.rating,
          features: c.features,
          isActive: true,
        },
      },
      { upsert: true },
    );
  }
}

function resolveZone(pickup: string, delivery: string): {
  zone: 'intra_city' | 'regional' | 'metro' | 'national' | 'special';
  multiplier: number;
  baseDays: number;
} {
  if (pickup.slice(0, 3) === delivery.slice(0, 3)) {
    return { zone: 'intra_city', multiplier: 0.85, baseDays: 2 };
  }
  if (pickup[0] === delivery[0]) {
    return { zone: 'regional', multiplier: 1.0, baseDays: 3 };
  }
  const metros = new Set(['1', '4', '5', '6', '7']);
  if (metros.has(pickup[0]) && metros.has(delivery[0])) {
    return { zone: 'metro', multiplier: 1.15, baseDays: 3 };
  }
  if (delivery.startsWith('79') || delivery.startsWith('19')) {
    return { zone: 'special', multiplier: 1.45, baseDays: 6 };
  }
  return { zone: 'national', multiplier: 1.25, baseDays: 4 };
}

export class MockExpressAdapter implements CourierAdapter {
  readonly code = 'speedx-mock';
  readonly name = 'Speed Express Aggregator (Dynamic DB Rates)';

  async checkServiceability(pickupPincode: string, deliveryPincode: string) {
    const valid = /^\d{6}$/.test(pickupPincode) && /^\d{6}$/.test(deliveryPincode);
    if (!valid || deliveryPincode.startsWith('00')) {
      return {
        serviceable: false,
        codAvailable: false,
        zone: 'national' as const,
        estimatedDays: 0,
      };
    }
    const { zone, baseDays } = resolveZone(pickupPincode, deliveryPincode);
    return {
      serviceable: true,
      codAvailable: !deliveryPincode.startsWith('99'),
      zone,
      estimatedDays: baseDays,
    };
  }

  async getRates(input: RateQuoteInput): Promise<RateQuote[]> {
    const service = await this.checkServiceability(input.pickupPincode, input.deliveryPincode);
    if (!service.serviceable) return [];

    const carriers = await getActiveCarriers();
    const { multiplier, baseDays } = resolveZone(input.pickupPincode, input.deliveryPincode);
    const { chargedWeightGrams } = calculateChargedWeightGrams(
      input.weightGrams,
      input.lengthCm,
      input.breadthCm,
      input.heightCm,
    );
    const extraSlabs = Math.max(0, Math.ceil(chargedWeightGrams / 500) - 1);

    return carriers
      .map((c) => {
        const carrierCost = (c.base500g + extraSlabs * c.extra500g) * multiplier;
        const markupMultiplier = 1 + (c.platformMarkupPercent || 0) / 100;
        const baseCharge = Math.round(carrierCost * markupMultiplier * 100) / 100;
        const codCharge =
          input.paymentMode === 'cod'
            ? Math.round(Math.max(c.codMin, input.declaredValue * c.codPercent) * 100) / 100
            : 0;
        const gstAmount = Math.round((baseCharge + codCharge) * 0.18 * 100) / 100;
        const totalCharge = Math.round((baseCharge + codCharge + gstAmount) * 100) / 100;
        const estimatedDays = Math.max(1, baseDays + c.speedBonusDays);
        const eta = new Date();
        eta.setDate(eta.getDate() + estimatedDays);

        return {
          courierCode: c.code,
          courierName: c.name,
          serviceName: c.serviceName,
          mode: c.mode,
          courierCategory: c.courierCategory,
          availableShipmentTypes: c.availableShipmentTypes,
          useBarcodeInventory: c.useBarcodeInventory,
          estimatedDays,
          estimatedDeliveryDate: eta.toISOString(),
          chargedWeightGrams,
          baseCharge,
          codCharge,
          gstAmount,
          totalCharge,
          rating: c.rating,
          serviceable: input.paymentMode === 'cod' ? service.codAvailable : true,
          features: c.features,
        };
      })
      .sort((a, b) => a.totalCharge - b.totalCharge);
  }

  async bookShipment(input: BookShipmentInput): Promise<BookShipmentResult> {
    const carriers = await getActiveCarriers();
    const carrier = carriers.find((c) => c.code === input.courierCode) ?? carriers[0] ?? DEFAULT_CARRIERS[0];
    const awb = generateAwb(carrier.awbPrefix);
    const pickupScheduledAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    return {
      awb,
      providerReference: `${carrier.code.toUpperCase()}-${Date.now()}`,
      labelUrl: `/dashboard/shipments/${awb}/label`,
      pickupScheduledAt,
    };
  }

  async cancelShipment(_awb: string): Promise<{ cancelled: boolean; message: string }> {
    return { cancelled: true, message: 'Shipment cancellation confirmed with carrier.' };
  }
}

export const courierAdapter = new MockExpressAdapter();
