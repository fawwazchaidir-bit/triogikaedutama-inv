/**
 * Katalog scope kredensial mesin. Scope = izin SEMPIT per kredensial (least privilege): kredensial website tidak dapat
 * memakai jalur reimbursement dan sebaliknya. Tambah scope baru HANYA bersama endpoint yang memakainya
 * (`participant-payments:read` didaftarkan lebih dulu agar dapat diberikan pada kredensial; endpoint GET status & PDF menyusul pada fase yang sama).
 */
export const INTEGRATION_SCOPES = {
  "participant-payments:write": "Website: mengirim pembayaran peserta (Midtrans) yang sudah terverifikasi",
  "participant-payments:read": "Website: membaca status & PDF invoice/kwitansi pembayaran peserta",
  "lms-sales:write": "LMS: mengirim penjualan checkout e-learning yang sudah lunas (kwitansi seri KW-LMS-)",
  "reimbursements:write": "Portal: mengajukan klaim reimbursement yang sudah disetujui atasan",
  "reimbursements:read": "Portal: membaca status klaim reimbursement",
} as const;

export type IntegrationScope = keyof typeof INTEGRATION_SCOPES;
export const SCOPE_IDS = Object.keys(INTEGRATION_SCOPES) as [IntegrationScope, ...IntegrationScope[]];
export const isScope = (v: string): v is IntegrationScope => v in INTEGRATION_SCOPES;
