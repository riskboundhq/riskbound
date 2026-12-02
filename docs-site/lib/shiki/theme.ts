import type { ThemeRegistration } from "shiki";

// The code theme: near-black with the brand's soft red for keywords and
// greys for the rest, so code reads calmly next to the page.
export const riskboundTheme: ThemeRegistration = {
  name: "riskbound",
  type: "dark",
  colors: {
    "editor.background": "#0c090a",
    "editor.foreground": "#e9e4e6",
  },
  tokenColors: [
    {
      scope: ["comment", "punctuation.definition.comment"],
      settings: { foreground: "#8a7d81" },
    },
    {
      scope: [
        "keyword",
        "storage",
        "storage.type",
        "storage.modifier",
        "keyword.control",
        "keyword.operator.word",
        "keyword.operator.new",
        "keyword.operator.expression",
      ],
      settings: { foreground: "#ff4d6d" },
    },
    {
      scope: ["string", "string.quoted", "string.template", "markup.inline.raw"],
      settings: { foreground: "#e3bcc5" },
    },
    {
      scope: [
        "constant.numeric",
        "constant.language",
        "constant.character.escape",
        "constant.other.option",
        "support.constant",
      ],
      settings: { foreground: "#ff8fa3" },
    },
    {
      scope: ["entity.name.function", "support.function", "meta.function-call"],
      settings: { foreground: "#ffffff" },
    },
    {
      scope: [
        "entity.name.type",
        "entity.name.class",
        "support.type",
        "support.class",
        "entity.other.attribute-name",
      ],
      settings: { foreground: "#f6d4dc" },
    },
    {
      scope: ["variable.language", "variable.parameter"],
      settings: { foreground: "#ffb3c1" },
    },
    {
      scope: ["support.type.property-name", "meta.object-literal.key", "variable.other.property"],
      settings: { foreground: "#d4cacd" },
    },
    {
      scope: ["punctuation", "keyword.operator", "meta.brace"],
      settings: { foreground: "#a3969a" },
    },
  ],
};
