
"use strict";

const crypto = require("node:crypto");
const { generateInvoicePdf } = require("./invoice-pdf");

const BASE = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

const ORDER = /^BDJ-[A-HJ-NP-Z2-9]{4}$/;

const reply = (res, status, error) =>
  res.status(status).json({
    success: false,
    error
  });

async function query(table, params) {
  const response = await fetch(
    `${BASE}/rest/v1/${table}?${new URLSearchParams(params)}`,
    {
      headers: {
        apikey: KEY,
        Authorization: `Bearer ${KEY}`
      },
      signal: AbortSignal.timeout(12000),
      cache: "no-store"
    }
  );

  if (!response.ok) {
    throw new Error(`${table}: ${response.status}`);
  }

  return response.json();
}

function sameEmail(first, second) {
  const a = crypto
    .createHash("sha256")
    .update(String(first || "").trim().toLowerCase())
    .digest();

  const b = crypto
    .createHash("sha256")
    .update(String(second || "").trim().toLowerCase())
    .digest();

  return crypto.timingSafeEqual(a, b);
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");

    return reply(
      res,
      405,
      "Metode tidak diizinkan."
    );
  }

  if (!BASE || !KEY) {
    return reply(
      res,
      503,
      "Konfigurasi server belum siap."
    );
  }

  try {
    const body =
      typeof req.body === "string"
        ? JSON.parse(req.body)
        : req.body;

    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Buffer.byteLength(JSON.stringify(body)) > 2048
    ) {
      return reply(res, 400, "Data tidak valid.");
    }

    const number = String(body.order_number || "")
      .trim()
      .toUpperCase();

    const email = String(body.buyer_email || "")
      .trim()
      .toLowerCase();

    if (
      !ORDER.test(number) ||
      email.length > 254 ||
      !/^\S+@\S+\.\S+$/.test(email)
    ) {
      return reply(
        res,
        400,
        "Nomor pesanan atau email tidak valid."
      );
    }

    const orders = await query("orders", {
      select:
        "id,order_number,buyer_email,payment_status,payment_review_status",
      order_number: `eq.${number}`,
      limit: "1"
    });

    const o = orders?.[0];

    if (!o || !sameEmail(email, o.buyer_email)) {
      return reply(
        res,
        403,
        "Data verifikasi tidak cocok."
      );
    }

    if (
      o.payment_status !== "PAID" ||
      o.payment_review_status !== "APPROVED"
    ) {
      return reply(
        res,
        403,
        "Invoice hanya tersedia setelah diverifikasi OWNER."
      );
    }

    // Menggunakan generator PDF yang sama
    // dengan invoice otomatis melalui email.
    const invoice = await generateInvoicePdf(number);

    // Memastikan invoice berasal dari pesanan
    // dan email yang telah diverifikasi.
    if (
      !invoice ||
      invoice.orderId !== o.id ||
      invoice.orderNumber !== number ||
      !sameEmail(email, invoice.buyerEmail) ||
      !Buffer.isBuffer(invoice.pdf) ||
      invoice.pdf.length === 0
    ) {
      throw new Error("Hasil invoice tidak valid.");
    }

    const pdf = invoice.pdf;

    res.setHeader(
      "Content-Type",
      "application/pdf"
    );

    res.setHeader(
      "Content-Disposition",
      `attachment; filename="INVOICE-${number}.pdf"`
    );

    res.setHeader(
      "Content-Length",
      String(pdf.length)
    );

    return res.status(200).send(pdf);

  } catch (err) {
    console.error(
      "Invoice racepack:",
      err?.message
    );

    return reply(
      res,
      503,
      "Invoice sementara tidak tersedia."
    );
  }
};
