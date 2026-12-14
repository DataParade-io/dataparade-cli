import express from "express";
import Stripe from "stripe";
import sgMail from "@sendgrid/mail";
import { Pool } from "pg";

const app = express();
app.use(express.json());
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? "");
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
sgMail.setApiKey(process.env.SENDGRID_API_KEY ?? "");

app.post("/api/signup", async (req, res) => {
  const { email, fullName, password } = req.body;
  await pool.query("INSERT INTO customers (email, full_name, password_hash) VALUES ($1, $2, $3)", [email, fullName, password]);
  await sgMail.send({ to: email, from: "orders@example.test", subject: "Welcome", text: `Hi ${fullName}` });
  res.status(201).json({ ok: true });
});

app.post("/api/checkout", async (req, res) => {
  const { email, amountCents } = req.body;
  const intent = await stripe.paymentIntents.create({ amount: amountCents, currency: "usd", receipt_email: email });
  res.json({ clientSecret: intent.client_secret });
});

app.listen(3000);
