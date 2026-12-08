import { describe, expect, it } from "vitest";
import { routes } from "../src/app/routes";
import type { RouteObject } from "react-router-dom";

function paths(list: RouteObject[], prefix = ""): string[] {
  return list.flatMap((route) => {
    const own = route.path ? `${prefix}/${route.path}`.replace(/\/+/g, "/") : prefix;
    return [...(route.path ? [own] : []), ...paths(route.children ?? [], own)];
  });
}

describe("admin alerts routes", () => {
  it("exist only under /admin, never under /account", () => {
    const all = paths(routes);
    expect(all).toContain("/admin/alerts");
    expect(all).not.toContain("/account/alerts");
  });
});
