import type { NextApiRequest, NextApiResponse } from "next";
import { and, eq } from "drizzle-orm";
import { db } from "~/db";
import { courses } from "~/db/schema";
import { findCoupon } from "~/lib/coupons";
import { requireUser } from "~/lib/guards";
import { stripe } from "~/lib/stripe";

function discountedAmount(cents: number, discount: ReturnType<typeof findCoupon>) {
  if (!discount || new Date(discount.endsAt) < new Date()) {
    return cents;
  }
  let total = cents;
  if (discount.percentOff) {
    total = Math.round(total * (1 - discount.percentOff / 100));
  }
  if (discount.amountOff) {
    total = total - discount.amountOff;
  }
  return Math.max(total, 0);
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).end();

  const user = await requireUser(req, res);
  if (!user) return;

  const [course] = await db
    .select()
    .from(courses)
    .where(and(eq(courses.id, Number(req.body.courseId)), eq(courses.published, true)));
  if (!course) return res.status(404).json({ error: "Course not found" });

  const amount = discountedAmount(course.priceCents, findCoupon(req.body.coupon ?? undefined));

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    customer_email: user.email,
    line_items: [
      {
        quantity: 1,
        price_data: { currency: "usd", unit_amount: amount, product_data: { name: course.title } },
      },
    ],
    metadata: { userId: String(user.id), courseId: String(course.id) },
    success_url: `${process.env.NEXT_PUBLIC_SITE_URL}/learn/${course.id}`,
    cancel_url: `${process.env.NEXT_PUBLIC_SITE_URL}/courses/${course.slug}`,
  });

  return res.status(200).json({ url: session.url });
}
