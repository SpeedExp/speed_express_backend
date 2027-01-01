import type { CourierCategory, ShipmentType } from '../../models/CourierBarcode';

export interface RateQuoteInput {
  pickupPincode: string;
  deliveryPincode: string;
  weightGrams: number;
  lengthCm: number;
  breadthCm: number;
  heightCm: number;
  paymentMode: 'prepaid' | 'cod';
  declaredValue: number;
}

export interface RateQuote {
  courierCode: string;
  courierName: string;
  serviceName: string;
  mode: 'air' | 'surface';
  courierCategory: CourierCategory;
  availableShipmentTypes: ShipmentType[];
  useBarcodeInventory: boolean;
  estimatedDays: number;
  estimatedDeliveryDate: string;
  chargedWeightGrams: number;
  baseCharge: number;
  codCharge: number;
  gstAmount: number;
  totalCharge: number;
  rating: number;
  serviceable: boolean;
  features: string[];
}

export interface BookShipmentInput {
  orderNumber: string;
  courierCode: string;
  paymentMode: 'prepaid' | 'cod';
  codAmount: number;
  pickup: {
    contactName: string;
    phone: string;
    addressLine1: string;
    city: string;
    state: string;
    pincode: string;
  };
  delivery: {
    name: string;
    phone: string;
    addressLine1: string;
    city: string;
    state: string;
    pincode: string;
  };
  chargedWeightGrams: number;
}

export interface BookShipmentResult {
  awb: string;
  providerReference: string;
  labelUrl: string;
  pickupScheduledAt: Date;
}

export interface CourierAdapter {
  readonly code: string;
  readonly name: string;
  checkServiceability(pickupPincode: string, deliveryPincode: string): Promise<{
    serviceable: boolean;
    codAvailable: boolean;
    zone: 'intra_city' | 'regional' | 'metro' | 'national' | 'special';
    estimatedDays: number;
  }>;
  getRates(input: RateQuoteInput): Promise<RateQuote[]>;
  bookShipment(input: BookShipmentInput): Promise<BookShipmentResult>;
  cancelShipment(awb: string): Promise<{ cancelled: boolean; message: string }>;
}

export function calculateVolumetricWeightGrams(
  lengthCm: number,
  breadthCm: number,
  heightCm: number,
): number {
  // Standard Indian courier divisor: 5000 cm³/kg (avoid float drift like 1800.0000000000002)
  const volumeCm3 = Math.max(0, lengthCm) * Math.max(0, breadthCm) * Math.max(0, heightCm);
  return Math.max(1, Math.ceil((volumeCm3 * 1000) / 5000 - 1e-9));
}

export function calculateChargedWeightGrams(
  actualGrams: number,
  lengthCm: number,
  breadthCm: number,
  heightCm: number,
): { volumetricWeightGrams: number; chargedWeightGrams: number } {
  const volumetricWeightGrams = calculateVolumetricWeightGrams(lengthCm, breadthCm, heightCm);
  const rawMax = Math.max(actualGrams, volumetricWeightGrams);
  // Billable in 500g slabs (min 500g)
  const chargedWeightGrams = Math.max(500, Math.ceil(rawMax / 500 - 1e-9) * 500);
  return { volumetricWeightGrams, chargedWeightGrams };
}
