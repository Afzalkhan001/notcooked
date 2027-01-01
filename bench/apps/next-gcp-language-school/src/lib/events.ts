import { PubSub } from '@google-cloud/pubsub';
import { z } from 'zod';
import { requireEnv } from '@/lib/env';

const pubsub = new PubSub();

export const schoolEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('booking.created'), bookingId: z.cuid() }),
  z.object({ type: z.literal('lesson.completed'), lessonId: z.cuid() }),
  z.object({ type: z.literal('certificate.requested'), certificateId: z.cuid() }),
  z.object({ type: z.literal('company.enrolled'), enrolmentId: z.cuid() }),
]);

export type SchoolEvent = z.infer<typeof schoolEvent>;

export async function publishEvent(event: SchoolEvent) {
  await pubsub.topic(requireEnv('EVENTS_TOPIC')).publishMessage({ json: event });
}
