import { useState } from "react";
import type { PublicLensTypeDto } from "@soluciones-opticas/shared";
import { LensCompatibility } from "./LensCompatibility";
import { WhatsAppButton } from "../ui/WhatsAppButton";
import { LENS_COMPATIBILITY_ENABLED } from "../../lib/features";
import { buildLensInquiryMessage, type LensInquiryContext } from "../../lib/whatsapp";

/**
 * RF-16 — the web sells frames; complete glasses with lenses are asked
 * about over WhatsApp. The chips (when the compatibility section is on)
 * only say which lens the visitor means. Nothing here creates an order,
 * touches stock or shows a price.
 */
export function LensInquiry({
  lensTypes,
  context,
}: {
  lensTypes: PublicLensTypeDto[];
  context: Omit<LensInquiryContext, "lensTypeName">;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = lensTypes.find((type) => type.id === selectedId) ?? null;
  const message = buildLensInquiryMessage({ ...context, lensTypeName: selected?.name ?? null });

  return (
    <div className="space-y-4">
      {LENS_COMPATIBILITY_ENABLED && (
        <LensCompatibility lensTypes={lensTypes} selectedId={selectedId} onSelect={setSelectedId} />
      )}
      <WhatsAppButton message={message}>Consultar por cristales especiales</WhatsAppButton>
    </div>
  );
}
