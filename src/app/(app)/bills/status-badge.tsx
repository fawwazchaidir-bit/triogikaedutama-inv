import { Badge } from "@/components/ui/badge";
import type { VendorBillDto } from "@/server/services/vendor-bills";

export function BillStatusBadge({ bill: b }: { bill: Pick<VendorBillDto, "status" | "statusLabel" | "remaining" | "paid" | "overdue"> }) {
  if (b.status === "PENDING") return <Badge tone="amber">{b.statusLabel}</Badge>;
  if (b.status === "REJECTED") return <Badge tone="dark">{b.statusLabel}</Badge>;
  if (b.status === "CANCELLED") return <Badge tone="dark">{b.statusLabel}</Badge>;
  if (b.remaining === 0) return <Badge tone="green">Lunas</Badge>;
  if (b.overdue) return <Badge tone="red">Lewat jatuh tempo</Badge>;
  return <Badge tone={b.paid > 0 ? "blue" : "gray"}>{b.paid > 0 ? "Dibayar sebagian" : "Belum dibayar"}</Badge>;
}
