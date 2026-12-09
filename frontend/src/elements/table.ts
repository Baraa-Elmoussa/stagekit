// table: header and body cells; numbers with `digits` decimals; highlighted rows get the accent
// background (cross-faded over the step).

import { defineComponent, h } from "vue";
import { elementProps, fadeCss, fontSize, useFadePatches } from "./common";

/** A cell as text: numbers with `digits` decimals, except whole numbers (integers stay integers). */
export function formatCell(value: string | number | boolean | null, digits: number | null): string {
  if (value === null) return "";
  if (typeof value === "number") {
    return digits !== null && Number.isFinite(value) && !Number.isInteger(value) ? value.toFixed(digits) : String(value);
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  return value;
}

export const TableElement = defineComponent({
  name: "SkTable",
  props: elementProps<"table">(),
  setup(props) {
    const fade = useFadePatches(props.ctx, ["highlight"]);
    return () => {
      const p = props.props;
      const transition = fadeCss(fade.value, "background-color");
      return h("div", { class: "sk-table-box" }, [
        h("table", { class: "sk-table", style: { fontSize: fontSize(p.size) } }, [
          p.columns.length ? h("thead", [h("tr", p.columns.map((column, i) => h("th", { key: i }, column)))]) : null,
          h(
            "tbody",
            p.rows.map((row, r) =>
              h(
                "tr",
                { key: r, class: { "sk-on": p.highlight.includes(r) }, style: { transition } },
                row.map((cell, i) => h("td", { key: i, class: { "sk-num": typeof cell === "number" } }, formatCell(cell, p.digits))),
              ),
            ),
          ),
        ]),
      ]);
    };
  },
});
