export function shouldPromptForPartialReactivation(totalPaid: number, invoiceTotal: number): boolean {
  return (
    Number.isFinite(totalPaid) && Number.isFinite(invoiceTotal) && invoiceTotal > 0 && totalPaid > invoiceTotal / 2
  );
}
