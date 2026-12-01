export type PaymentFollowupResponse = {
  data?: {
    mikrotikReactivation?: {
      facturaId: string;
      suscripcionId: string;
      invoiceTotal: number;
      totalPaid: number;
      requiresConfirmation: boolean;
      status?: "pending" | "reactivated" | "failed";
      error?: string;
    } | null;
  };
};

type FollowupResult = {
  status: "none" | "pending" | "reactivated" | "declined" | "failed";
  message?: string;
};

type PartialReactivation = NonNullable<NonNullable<PaymentFollowupResponse["data"]>["mikrotikReactivation"]>;

async function requestPartialReactivation(reactivation: PartialReactivation): Promise<FollowupResult> {
  try {
    const response = await fetch("/api/mikrotik/reactivate-after-payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        facturaId: reactivation.facturaId,
        suscripcionId: reactivation.suscripcionId,
        confirmed: true,
      }),
    });
    const result = (await response.json()) as { success?: boolean; error?: string; data?: { status?: string } };
    if (!response.ok || !result.success) {
      return {
        status: "failed",
        message: result.error ?? "El pago se registró, pero no se pudo reactivar el servicio.",
      };
    }
    return result.data?.status === "pending"
      ? { status: "pending", message: "Reactivación en cola; el router la aplicará en su próxima sincronización." }
      : { status: "reactivated" };
  } catch (error) {
    return {
      status: "failed",
      message:
        error instanceof Error
          ? `El pago se registró, pero no se pudo reactivar el servicio: ${error.message}`
          : "El pago se registró, pero no se pudo reactivar el servicio.",
    };
  }
}

export async function followMikrotikPayment(responseData: PaymentFollowupResponse): Promise<FollowupResult> {
  const reactivation = responseData.data?.mikrotikReactivation;
  if (!reactivation) return { status: "none" };
  if (reactivation.status === "failed") {
    return {
      status: "failed",
      message: `El pago se registró, pero el router no reactivó el servicio: ${reactivation.error ?? "revisa el router"}`,
    };
  }
  if (reactivation.status === "pending") {
    return { status: "pending", message: "Reactivación en cola; el router la aplicará en su próxima sincronización." };
  }
  if (!reactivation.requiresConfirmation) return { status: "reactivated" };

  const confirmed = window.confirm(
    `El pago acumulado es RD$ ${reactivation.totalPaid.toFixed(2)} de RD$ ${reactivation.invoiceTotal.toFixed(2)}. ` +
      "¿Confirmas reactivar el servicio de internet?",
  );
  if (!confirmed) return { status: "declined" };
  return requestPartialReactivation(reactivation);
}
