/**
 * Channel_Router (pure function).
 *
 * Selects the set of Notification_Channels to attempt for a classified
 * recipient, given the computed deliverability of each channel. Any channel
 * that is excluded is reported as `skipped` up front.
 *
 * Rules (see design.md, Channel_Router):
 * - International recipients: `sms` is always excluded (skipped); `email` is
 *   selected only when email-deliverable.
 * - Domestic recipients: `sms` selected when SMS-deliverable else skipped;
 *   `email` selected when email-deliverable else skipped.
 *
 * @param {'domestic' | 'international'} classification
 * @param {{ smsDeliverable: boolean, emailDeliverable: boolean }} deliverability
 * @returns {{ channels: Array<'sms' | 'email'>, skipped: Array<'sms' | 'email'> }}
 */
export function routeChannels(classification, deliverability) {
  const { smsDeliverable, emailDeliverable } = deliverability;
  const channels = [];
  const skipped = [];

  if (classification === 'international') {
    // International recipients never receive SMS.
    skipped.push('sms');
  } else if (smsDeliverable) {
    // Domestic recipient with a deliverable SMS channel.
    channels.push('sms');
  } else {
    skipped.push('sms');
  }

  if (emailDeliverable) {
    channels.push('email');
  } else {
    skipped.push('email');
  }

  return { channels, skipped };
}
