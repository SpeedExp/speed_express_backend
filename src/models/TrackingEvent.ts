import mongoose, { Schema, type Document } from 'mongoose';
import type { ShipmentStatus } from './Shipment';

export interface ITrackingEvent extends Document {
  _id: mongoose.Types.ObjectId;
  organizationId: mongoose.Types.ObjectId;
  shipmentId: mongoose.Types.ObjectId;
  awb: string;
  status: ShipmentStatus;
  title: string;
  description: string;
  location: string;
  source: 'system' | 'courier_webhook' | 'manual' | 'sync_job';
  eventTime: Date;
  createdAt: Date;
}

const trackingEventSchema = new Schema<ITrackingEvent>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    shipmentId: { type: Schema.Types.ObjectId, ref: 'Shipment', required: true },
    awb: { type: String, required: true, uppercase: true, trim: true },
    status: { type: String, required: true },
    title: { type: String, required: true },
    description: { type: String, default: '' },
    location: { type: String, default: '' },
    source: {
      type: String,
      enum: ['system', 'courier_webhook', 'manual', 'sync_job'],
      default: 'system',
    },
    eventTime: { type: Date, default: () => new Date() },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    collection: 'tracking_events',
  },
);

trackingEventSchema.index({ shipmentId: 1, eventTime: -1 });
trackingEventSchema.index({ awb: 1, eventTime: -1 });
trackingEventSchema.index({ organizationId: 1, eventTime: -1 });

export const TrackingEvent = mongoose.model<ITrackingEvent>('TrackingEvent', trackingEventSchema);
