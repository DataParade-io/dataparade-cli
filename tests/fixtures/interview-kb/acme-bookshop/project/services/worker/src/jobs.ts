import Analytics from "analytics-node";
import Stripe from "stripe";

const analytics = new Analytics(process.env.SEGMENT_WRITE_KEY ?? "");
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? "");

export async function trackOrder(userId: string, email: string, total: number) {
  analytics.track({ userId, event: "Order Completed", properties: { email, total } });
}

export async function refund(paymentIntentId: string) {
  await stripe.refunds.create({ payment_intent: paymentIntentId });
}
