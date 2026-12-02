import { describe, expect, it } from "vitest";
import {
  PRICING_RULES_ID,
  discountPercentOf,
  groupMatches,
  mercadoPagoItemSplit,
  priceCart,
  variantDisplayPricing,
  type PricingGroup,
  type PricingLine,
  type PricingTarget,
} from "../../src/lib/pricing/engine.js";

const peso = (n: number) => BigInt(Math.round(n * 100));

function line(
  key: string,
  base: number,
  quantity = 1,
  over: Partial<PricingLine> = {},
): PricingLine {
  return {
    key,
    variantId: `v-${key}`,
    productId: `p-${key}`,
    brandId: "b1",
    categoryId: "c1",
    modelCode: null,
    baseUnitCents: peso(base),
    extraUnitCents: 0n,
    quantity,
    ...over,
  };
}

let seq = 0;
function group(
  kind: PricingGroup["kind"],
  value: { pct?: number; off?: number },
  targets: PricingTarget[],
  over: Partial<PricingGroup> = {},
): PricingGroup {
  seq += 1;
  return {
    promotionId: `promo-${seq}`,
    promotionName: `Promo ${seq}`,
    publicLabel: null,
    kind,
    groupId: `g-${seq}`,
    percentBp: value.pct !== undefined ? Math.round(value.pct * 100) : null,
    amountOffCents: value.off !== undefined ? peso(value.off) : null,
    startsAt: new Date("2026-01-01T00:00:00Z"),
    endsAt: null,
    targets,
    ...over,
  };
}
const inc = (type: PricingTarget["type"], targetId: string): PricingTarget => ({
  type,
  targetId,
  excluded: false,
});
const exc = (type: PricingTarget["type"], targetId: string): PricingTarget => ({
  type,
  targetId,
  excluded: true,
});

const price = (
  lines: PricingLine[],
  groups: PricingGroup[],
  method: "MERCADOPAGO" | "BANK_TRANSFER" = "MERCADOPAGO",
  transferPercentBp: number | null = null,
) => priceCart({ lines, groups, paymentMethod: method, transferPercentBp });

describe("pricing engine — percentage / fixed", () => {
  it("sin descuento", () => {
    const r = price([line("a", 1000, 2)], []);
    expect(r.itemsSubtotalCents).toBe(peso(2000));
    expect(r.discountTotalCents).toBe(0n);
    expect(r.lines[0]!.benefit).toBeNull();
    expect(r.applications).toEqual([]);
  });

  it.each([
    ["PRODUCT", inc("PRODUCT", "p-a")],
    ["VARIANT", inc("VARIANT", "v-a")],
    ["BRAND", inc("BRAND", "b1")],
    ["CATEGORY", inc("CATEGORY", "c1")],
    ["MODEL_CODE", inc("MODEL_CODE", "tj-8604")],
  ])("%s: 10 %% sobre el armazón", (_n, target) => {
    const r = price(
      [line("a", 1000, 2, { modelCode: "TJ8604" })],
      [group("PERCENTAGE", { pct: 10 }, [target])],
    );
    expect(r.lines[0]!.discountCents).toBe(peso(200));
    expect(r.lines[0]!.lineCents).toBe(peso(1800));
    expect(r.applications).toHaveLength(1);
  });

  it("el cristal nunca se descuenta", () => {
    const l = line("a", 1000, 1, { extraUnitCents: peso(500) });
    const r = price([l], [group("PERCENTAGE", { pct: 50 }, [inc("PRODUCT", "p-a")])]);
    expect(r.lines[0]!.regularUnitCents).toBe(peso(1500));
    expect(r.lines[0]!.discountCents).toBe(peso(500));
    expect(r.lines[0]!.lineCents).toBe(peso(1000));
  });

  it("exclusiones ganan sobre inclusiones", () => {
    const g = group("PERCENTAGE", { pct: 10 }, [inc("BRAND", "b1"), exc("PRODUCT", "p-b")]);
    const r = price([line("a", 1000), line("b", 1000)], [g]);
    expect(r.lines[0]!.discountCents).toBe(peso(100));
    expect(r.lines[1]!.discountCents).toBe(0n);
    expect(groupMatches(g, line("b", 1))).toBe(false);
  });

  it("promoción sin inclusiones no aplica a nada", () => {
    const g = group("PERCENTAGE", { pct: 50 }, [exc("PRODUCT", "p-z")]);
    expect(groupMatches(g, line("a", 1000))).toBe(false);
    expect(groupMatches(group("PERCENTAGE", { pct: 50 }, []), line("a", 1000))).toBe(false);
    expect(price([line("a", 1000)], [g]).discountTotalCents).toBe(0n);
  });

  it("MODEL_CODE compara normalizado", () => {
    const g = group("PERCENTAGE", { pct: 10 }, [inc("MODEL_CODE", "h 3533")]);
    expect(groupMatches(g, line("a", 1, 1, { modelCode: "H3533" }))).toBe(true);
    expect(groupMatches(g, line("a", 1, 1, { modelCode: "H3534" }))).toBe(false);
    expect(groupMatches(g, line("a", 1, 1, { modelCode: null }))).toBe(false);
  });

  it("fijo mayor que el precio: tope en el precio", () => {
    const r = price(
      [line("a", 3000, 2)],
      [group("FIXED_AMOUNT", { off: 5000 }, [inc("PRODUCT", "p-a")])],
    );
    expect(r.lines[0]!.discountCents).toBe(peso(6000));
    expect(r.lines[0]!.lineCents).toBe(0n);
  });

  it("fijo por unidad", () => {
    const r = price(
      [line("a", 65000, 2)],
      [group("FIXED_AMOUNT", { off: 5000 }, [inc("PRODUCT", "p-a")])],
    );
    expect(r.lines[0]!.discountCents).toBe(peso(10000));
    expect(discountPercentOf(peso(65000), peso(5000))).toBe(7);
  });

  it("redondeo: 33,33 % sobre $1.000,01 con piso", () => {
    const l = { ...line("a", 0), baseUnitCents: 100001n };
    const r = price([l], [group("PERCENTAGE", { pct: 33.33 }, [inc("PRODUCT", "p-a")])]);
    // floor(100001 × 3333 / 10000) = 33330
    expect(r.lines[0]!.discountCents).toBe(33330n);
    expect(r.lines[0]!.lineCents).toBe(66671n);
  });

  it("discountPercentOf", () => {
    expect(discountPercentOf(1000n, 0n)).toBeNull();
    expect(discountPercentOf(1000n, 333n)).toBe(33);
  });
});

describe("pricing engine — 2x1", () => {
  const g2 = () => group("TWO_FOR_ONE", {}, [inc("BRAND", "b1")]);

  it("$90.000 + $80.000 → paga $90.000", () => {
    const r = price([line("a", 80000), line("b", 90000)], [g2()]);
    expect(r.itemsSubtotalCents).toBe(peso(90000));
    expect(r.lines[0]!.bonifiedQuantity).toBe(1);
    expect(r.lines[1]!.bonifiedQuantity).toBe(0);
    expect(r.lines[1]!.benefit?.source).toBe("PROMOTION");
  });

  it("mismo precio", () => {
    const r = price([line("a", 50000), line("b", 50000)], [g2()]);
    expect(r.itemsSubtotalCents).toBe(peso(50000));
  });

  it("una línea con cantidad 2", () => {
    const r = price([line("a", 50000, 2)], [g2()]);
    expect(r.lines[0]!.bonifiedQuantity).toBe(1);
    expect(r.itemsSubtotalCents).toBe(peso(50000));
  });

  it("cantidad 3 → 1 gratis", () => {
    const r = price([line("a", 50000, 3)], [g2()]);
    expect(r.lines[0]!.bonifiedQuantity).toBe(1);
    expect(r.itemsSubtotalCents).toBe(peso(100000));
  });

  it("4 unidades con precios distintos: gratis las 2 más baratas", () => {
    const r = price(
      [line("a", 100000), line("b", 90000), line("c", 10000), line("d", 5000)],
      [g2()],
    );
    expect(r.itemsSubtotalCents).toBe(peso(190000));
    expect(r.lines.map((l) => l.bonifiedQuantity)).toEqual([0, 0, 1, 1]);
  });

  it("5 unidades → 2 gratis", () => {
    const r = price([line("a", 100, 3), line("b", 40, 2)], [g2()]);
    expect(r.lines[0]!.bonifiedQuantity + r.lines[1]!.bonifiedQuantity).toBe(2);
    expect(r.lines[1]!.bonifiedQuantity).toBe(2);
    expect(r.itemsSubtotalCents).toBe(peso(300));
  });

  it("producto fuera del 2x1 no se bonifica", () => {
    const g = group("TWO_FOR_ONE", {}, [inc("PRODUCT", "p-a"), inc("PRODUCT", "p-b")]);
    const r = price([line("a", 100), line("b", 50), line("c", 10)], [g]);
    expect(r.lines[2]!.discountCents).toBe(0n);
    expect(r.lines[1]!.bonifiedQuantity).toBe(1);
  });

  it("el orden de entrada no cambia el resultado", () => {
    const lines = [line("a", 70, 2), line("b", 70), line("c", 120), line("d", 30, 2)];
    const gs = [g2(), group("PERCENTAGE", { pct: 5 }, [inc("PRODUCT", "p-z")])];
    const ref = price(lines, gs);
    const refByKey = new Map(ref.lines.map((l) => [l.key, l]));
    for (const perm of [
      [3, 2, 1, 0],
      [1, 3, 0, 2],
      [2, 0, 3, 1],
    ]) {
      const r = price(
        perm.map((i) => lines[i]!),
        gs,
      );
      for (const l of r.lines) expect(l).toEqual(refByKey.get(l.key));
    }
  });
});

describe("pricing engine — no acumulable", () => {
  it("dos grupos superpuestos: gana el mayor", () => {
    const small = group("PERCENTAGE", { pct: 10 }, [inc("PRODUCT", "p-a")]);
    const big = group("PERCENTAGE", { pct: 30 }, [inc("BRAND", "b1")]);
    const r = price([line("a", 1000)], [small, big]);
    expect(r.lines[0]!.discountCents).toBe(peso(300));
    expect(r.applications).toHaveLength(1);
  });

  it("empate: inicio más antiguo, luego ids; independiente del orden", () => {
    const old = group("PERCENTAGE", { pct: 10 }, [inc("PRODUCT", "p-a")], {
      startsAt: new Date("2025-06-01"),
    });
    const recent = group("PERCENTAGE", { pct: 10 }, [inc("PRODUCT", "p-a")]);
    for (const gs of [
      [old, recent],
      [recent, old],
    ]) {
      const b = price([line("a", 1000)], gs).lines[0]!.benefit;
      expect(b?.source === "PROMOTION" && b.groupId).toBe(old.groupId);
    }
    const x = group("FIXED_AMOUNT", { off: 100 }, [inc("PRODUCT", "p-a")], {
      promotionId: "pb",
      groupId: "g1",
    });
    const y = group("FIXED_AMOUNT", { off: 100 }, [inc("PRODUCT", "p-a")], {
      promotionId: "pa",
      groupId: "g2",
    });
    for (const gs of [
      [x, y],
      [y, x],
    ]) {
      const b = price([line("a", 1000)], gs).lines[0]!.benefit;
      expect(b?.source === "PROMOTION" && b.promotionId).toBe("pa");
    }
  });

  it("grupos distintos sobre líneas distintas coexisten", () => {
    const g1 = group("PERCENTAGE", { pct: 10 }, [inc("PRODUCT", "p-a")]);
    const g2 = group("PERCENTAGE", { pct: 20 }, [inc("PRODUCT", "p-b")]);
    const r = price([line("a", 1000), line("b", 1000)], [g1, g2]);
    expect(r.discountTotalCents).toBe(peso(300));
    expect(r.applications).toHaveLength(2);
  });
});

describe("pricing engine — transferencia", () => {
  const T = 2000;
  it("sin promo: 20 %", () => {
    const r = price([line("a", 100000)], [], "BANK_TRANSFER", T);
    expect(r.itemsSubtotalCents).toBe(peso(80000));
    expect(r.applications[0]!.benefit.source).toBe("BANK_TRANSFER");
  });
  it("con promo 10 %: $80.000, nunca $72.000", () => {
    const g = group("PERCENTAGE", { pct: 10 }, [inc("PRODUCT", "p-a")]);
    const r = price([line("a", 100000)], [g], "BANK_TRANSFER", T);
    expect(r.itemsSubtotalCents).toBe(peso(80000));
    expect(price([line("a", 100000)], [g]).itemsSubtotalCents).toBe(peso(90000));
  });
  it("con promo 30 %: queda la promo", () => {
    const g = group("PERCENTAGE", { pct: 30 }, [inc("PRODUCT", "p-a")]);
    const r = price([line("a", 100000)], [g], "BANK_TRANSFER", T);
    expect(r.itemsSubtotalCents).toBe(peso(70000));
    expect(r.applications.map((a) => a.benefit.source)).toEqual(["PROMOTION"]);
  });
  it("empate → promoción", () => {
    const g = group("PERCENTAGE", { pct: 20 }, [inc("PRODUCT", "p-a")]);
    const r = price([line("a", 1000)], [g], "BANK_TRANSFER", T);
    expect(r.lines[0]!.benefit?.source).toBe("PROMOTION");
  });
  it("2x1 vs transferencia", () => {
    const g = group("TWO_FOR_ONE", {}, [inc("BRAND", "b1")]);
    // 2x1 libera 100 de 300 (33 %) > 20 %
    const a = price([line("a", 200), line("b", 100)], [g], "BANK_TRANSFER", T);
    expect(a.itemsSubtotalCents).toBe(peso(200));
    // 2x1 sobre 4 unidades: gratis 10+5 de 215 = 7 % < 20 % → transferencia en las 4
    const b = price(
      [line("a", 100), line("b", 90), line("c", 10), line("d", 5)],
      [g],
      "BANK_TRANSFER",
      T,
    );
    expect(b.itemsSubtotalCents).toBe(peso(164));
    expect(b.applications.map((x) => x.benefit.source)).toEqual(["BANK_TRANSFER"]);
  });
  it("líneas sin promo reciben transferencia; las con promo mayor la conservan", () => {
    const g = group("PERCENTAGE", { pct: 30 }, [inc("PRODUCT", "p-a")]);
    const r = price([line("a", 1000), line("b", 1000)], [g], "BANK_TRANSFER", T);
    expect(r.lines[0]!.discountCents).toBe(peso(300));
    expect(r.lines[1]!.discountCents).toBe(peso(200));
  });
  it("MERCADOPAGO ignora el porcentaje de transferencia", () => {
    expect(price([line("a", 1000)], [], "MERCADOPAGO", T).discountTotalCents).toBe(0n);
  });
});

describe("mercadoPagoItemSplit", () => {
  it("casos", () => {
    expect(mercadoPagoItemSplit(0n, 3)).toEqual([]);
    expect(mercadoPagoItemSplit(900n, 3)).toEqual([{ quantity: 3, unitCents: 300n }]);
    expect(mercadoPagoItemSplit(1000n, 3)).toEqual([
      { quantity: 2, unitCents: 333n },
      { quantity: 1, unitCents: 334n },
    ]);
    expect(
      mercadoPagoItemSplit(2n, 3).reduce((s, i) => s + BigInt(i.quantity) * i.unitCents, 0n),
    ).toBe(2n);
  });
  it("propiedad: suma exacta", () => {
    for (let q = 1; q <= 10; q++) {
      for (let c = 0n; c < 400n; c += 7n) {
        const items = mercadoPagoItemSplit(c, q);
        expect(items.reduce((s, i) => s + BigInt(i.quantity) * i.unitCents, 0n)).toBe(c);
        for (const i of items) expect(i.unitCents > 0n && i.quantity > 0).toBe(true);
      }
    }
  });
});

describe("variantDisplayPricing", () => {
  const g10 = group("PERCENTAGE", { pct: 10 }, [inc("PRODUCT", "p-a")]);
  it("sin promo: cuotas ceil y transferencia", () => {
    const r = variantDisplayPricing({
      line: { ...line("a", 0), baseUnitCents: 1000n },
      groups: [],
      transferPercentBp: 2000,
      installments: { count: 3, interestFree: true, appliesToDiscounted: false },
    });
    expect(r.finalCents).toBe(1000n);
    expect(r.discountPercent).toBeNull();
    expect(r.installments).toEqual({ count: 3, amountCents: 334n, interestFree: true });
    expect(r.transferCents).toBe(800n);
  });
  it("appliesToDiscounted false oculta cuotas con descuento", () => {
    const cfg = { count: 3, interestFree: true, appliesToDiscounted: false };
    const r = variantDisplayPricing({
      line: line("a", 1000),
      groups: [g10],
      transferPercentBp: null,
      installments: cfg,
    });
    expect(r.finalCents).toBe(peso(900));
    expect(r.discountPercent).toBe(10);
    expect(r.installments).toBeNull();
    const r2 = variantDisplayPricing({
      line: line("a", 1000),
      groups: [g10],
      transferPercentBp: null,
      installments: { ...cfg, appliesToDiscounted: true },
    });
    expect(r2.installments?.amountCents).toBe(peso(300));
  });
  it("transferencia no se muestra si no mejora", () => {
    const g30 = group("PERCENTAGE", { pct: 30 }, [inc("PRODUCT", "p-a")]);
    const r = variantDisplayPricing({
      line: line("a", 1000),
      groups: [g30],
      transferPercentBp: 2000,
      installments: null,
    });
    expect(r.transferCents).toBeNull();
    const r2 = variantDisplayPricing({
      line: line("a", 1000),
      groups: [g10],
      transferPercentBp: 2000,
      installments: null,
    });
    expect(r2.transferCents).toBe(peso(800));
    expect(
      variantDisplayPricing({
        line: line("a", 1000),
        groups: [],
        transferPercentBp: null,
        installments: null,
      }).transferCents,
    ).toBeNull();
  });
  it("2x1 es condicional y no baja el precio", () => {
    const g = group("TWO_FOR_ONE", {}, [inc("PRODUCT", "p-a")]);
    const r = variantDisplayPricing({
      line: line("a", 1000),
      groups: [g],
      transferPercentBp: null,
      installments: null,
    });
    expect(r.finalCents).toBe(peso(1000));
    expect(r.promotion).toEqual({ group: g, conditional: true });
    const r2 = variantDisplayPricing({
      line: line("a", 1000),
      groups: [g, g10],
      transferPercentBp: null,
      installments: null,
    });
    expect(r2.promotion?.conditional).toBe(false);
  });
  it("porcentaje sobre base+extra", () => {
    const l = { ...line("a", 1000), extraUnitCents: peso(1000) };
    const r = variantDisplayPricing({
      line: l,
      groups: [g10],
      transferPercentBp: null,
      installments: null,
    });
    expect(r.regularCents).toBe(peso(2000));
    expect(r.discountPercent).toBe(5);
  });
});

describe("pricing engine — propiedades (semilla fija)", () => {
  it("invariantes con carritos aleatorios", () => {
    let s = 123456789;
    const rnd = (n: number) => {
      s = (s * 1664525 + 1013904223) % 4294967296;
      return Math.floor((s / 4294967296) * n);
    };
    for (let iter = 0; iter < 300; iter++) {
      const lines = Array.from({ length: 1 + rnd(5) }, (_, i) =>
        line(`k${i}`, 0, 1 + rnd(4), {
          variantId: `v${rnd(4)}`,
          productId: `p${rnd(3)}`,
          baseUnitCents: BigInt(1 + rnd(2_000_000)),
          extraUnitCents: BigInt(rnd(300_000)),
        }),
      );
      const groups: PricingGroup[] = [];
      for (let g = 0; g < rnd(4); g++) {
        const kind = (["PERCENTAGE", "FIXED_AMOUNT", "TWO_FOR_ONE"] as const)[rnd(3)]!;
        groups.push(
          group(kind, { pct: 1 + rnd(99), off: 1 + rnd(30000) }, [
            inc("PRODUCT", `p${rnd(3)}`),
            inc("PRODUCT", `p${rnd(3)}`),
          ]),
        );
      }
      const method = rnd(2) ? "BANK_TRANSFER" : "MERCADOPAGO";
      const r = price(lines, groups, method, rnd(2) ? 2000 : null);
      expect(r.lines.reduce((a, l) => a + l.lineCents, 0n)).toBe(r.itemsSubtotalCents);
      expect(r.regularSubtotalCents - r.discountTotalCents).toBe(r.itemsSubtotalCents);
      for (const [i, l] of r.lines.entries()) {
        expect(l.discountCents >= 0n && l.discountCents <= l.regularLineCents).toBe(true);
        expect(l.bonifiedQuantity).toBeLessThanOrEqual(lines[i]!.quantity);
      }
      for (const a of r.applications) {
        if (a.benefit.source === "PROMOTION" && a.benefit.kind === "TWO_FOR_ONE") {
          const eligible = a.lineKeys.reduce(
            (n, k) => n + lines.find((l) => l.key === k)!.quantity,
            0,
          );
          const bonified = a.lineKeys.reduce(
            (n, k) => n + r.lines.find((l) => l.key === k)!.bonifiedQuantity,
            0,
          );
          expect(bonified).toBeLessThanOrEqual(Math.floor(eligible / 2));
        }
      }
      expect(r.lines.every((l, i) => l.key === lines[i]!.key)).toBe(true);
    }
  });
  it("PRICING_RULES_ID", () => {
    expect(PRICING_RULES_ID).toContain("promo-v1");
  });
});
