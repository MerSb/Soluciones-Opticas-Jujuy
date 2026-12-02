import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import {
  MultiSelectCombobox,
  type MultiSelectOption,
} from "../src/components/forms/MultiSelectCombobox";

// RF-22 — accessible multi-select: trigger, search, listbox, keyboard, chips.

const OPTIONS: MultiSelectOption[] = [
  { value: "negro", label: "Negro", count: 12, swatch: <i data-testid="dot-negro" /> },
  { value: "carey", label: "Carey", count: 5 },
  { value: "azul", label: "Azul", count: 3 },
  { value: "azul marino", label: "Azul marino", count: 2 },
];

function Harness({ onChange }: { onChange?: (v: string[]) => void }) {
  const [value, setValue] = useState<string[]>([]);
  return (
    <>
      <button type="button">antes</button>
      <MultiSelectCombobox
        label="Color"
        options={OPTIONS}
        value={value}
        onChange={(next) => {
          setValue(next);
          onChange?.(next);
        }}
      />
      <button type="button">después</button>
    </>
  );
}

const trigger = () => screen.getByRole("button", { name: /^Color/ });
const search = () => screen.getByRole("combobox");
const selected = () =>
  screen
    .getAllByRole("option")
    .filter((o) => o.getAttribute("aria-selected") === "true")
    .map((o) => o.textContent!.replace("✓", ""));

describe("MultiSelectCombobox", () => {
  it("opens and closes with the right aria, and moves the focus", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    // The panel holds a search box and buttons, not only a listbox: no
    // haspopup="listbox"; aria-controls only while the panel exists.
    expect(trigger().getAttribute("aria-haspopup")).toBeNull();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(trigger().getAttribute("aria-controls")).toBeNull();
    await user.click(trigger());
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(search());
    const list = screen.getByRole("listbox");
    expect(list.getAttribute("aria-multiselectable")).toBe("true");
    const panel = screen.getByRole("group", { name: "Elegir color" });
    expect(trigger().getAttribute("aria-controls")).toBe(panel.getAttribute("id"));
    expect(search().getAttribute("aria-controls")).toBe(list.getAttribute("id"));
    expect(screen.getAllByRole("option")).toHaveLength(4);
    await user.click(trigger());
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("Escape closes and returns the focus to the button", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(trigger());
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("Escape from the panel buttons closes too, and «Limpiar» keeps the focus in the panel", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    await user.click(screen.getByRole("option", { name: /Negro/ }));
    await user.click(screen.getByRole("button", { name: "Limpiar" }));
    // «Limpiar» disables itself; the focus must not fall to <body>.
    expect(document.activeElement).toBe(search());
    expect(screen.getByRole("button", { name: "Limpiar" })).toHaveProperty("disabled", true);
    screen.getByRole("button", { name: /^Seleccionar los/ }).focus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(trigger());
    // Live summary for screen readers.
    await user.click(trigger());
    expect(screen.getByText("4 resultados, 0 elegidos")).toBeTruthy();
  });

  it("closes when clicking outside, and when Tab leaves the control", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    await user.click(screen.getByRole("button", { name: "después" }));
    expect(screen.queryByRole("listbox")).toBeNull();
    await user.click(trigger());
    await user.tab(); // Limpiar is disabled → next focusable is «Seleccionar…»
    await user.tab();
    await user.tab();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("keyboard: arrows, Home, End, Enter and Space toggle; activedescendant follows", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    const options = () => screen.getAllByRole("option");
    expect(search().getAttribute("aria-activedescendant")).toBe(options()[0]!.id);
    await user.keyboard("{ArrowDown}");
    expect(search().getAttribute("aria-activedescendant")).toBe(options()[1]!.id);
    await user.keyboard("{Enter}");
    expect(selected()).toEqual(["Carey5"]);
    await user.keyboard("{End}");
    expect(search().getAttribute("aria-activedescendant")).toBe(options()[3]!.id);
    await user.keyboard(" ");
    expect(selected()).toEqual(["Carey5", "Azul marino2"]);
    await user.keyboard("{Home}");
    expect(search().getAttribute("aria-activedescendant")).toBe(options()[0]!.id);
    await user.keyboard("{ArrowUp}"); // wraps to the last
    expect(search().getAttribute("aria-activedescendant")).toBe(options()[3]!.id);
    await user.keyboard("{Enter}");
    expect(selected()).toEqual(["Carey5"]);
    expect(trigger().textContent).toContain("Color (1)");
  });

  it("searches by text (no accents, no case) and Space types while there is a query", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    await user.type(search(), "azul m");
    expect((search() as HTMLInputElement).value).toBe("azul m");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Azul marino2"]);
    await user.clear(search());
    await user.type(search(), "AZ");
    expect(screen.getAllByRole("option")).toHaveLength(2);
    await user.clear(search());
    await user.type(search(), "zzz");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByText("Sin resultados.")).toBeTruthy();
  });

  it("«Seleccionar los N resultados» uses the current search; «Limpiar» empties", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={onChange} />);
    await user.click(trigger());
    await user.click(screen.getByRole("option", { name: /Negro/ }));
    await user.type(search(), "azul");
    await user.click(screen.getByRole("button", { name: "Seleccionar los 2 resultados" }));
    expect(onChange).toHaveBeenLastCalledWith(["negro", "azul", "azul marino"]);
    expect(trigger().textContent).toContain("Color (3)");
    await user.click(screen.getByRole("button", { name: "Limpiar" }));
    expect(onChange).toHaveBeenLastCalledWith([]);
    expect(trigger().textContent).not.toContain("(");
  });

  it("shows chips that remove one value, and the variant count and swatch of each option", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    const negro = screen.getByRole("option", { name: /Negro/ });
    expect(within(negro).getByText("12")).toBeTruthy();
    expect(within(negro).getByTestId("dot-negro")).toBeTruthy();
    expect(
      within(screen.getByRole("option", { name: /Carey/ }).parentElement!).queryAllByTestId(
        "dot-negro",
      ),
    ).toHaveLength(1);
    await user.click(negro);
    await user.click(screen.getByRole("option", { name: /Carey/ }));
    await user.keyboard("{Escape}");
    const chips = screen.getByRole("list", { name: "Color elegidos" });
    expect(within(chips).getAllByRole("listitem")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Quitar Negro" }));
    expect(within(chips).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Quitar Negro" })).toBeNull();
    expect(trigger().textContent).toContain("Color (1)");
  });
});
