// Built-in media-render plugin. image.ts and graphics.ts live beside this
// module; core file reading and vision encoding remain available when disabled.

import type { PluginContext } from "../plugins";

export const manifest = {
  id: "media-render",
  name: "Media Render",
  version: "1.0.0",
  description: "Terminal image previews and native graphics protocol contributions.",
  builtIn: true,
  defaultEnabled: true,
} as const;

export function activate(ctx: PluginContext): void {
  ctx.registerConfigField({
    group: "Context",
    beforeField: "visionLowRes",
    field: {
      key: "imageVision",
      label: "Image vision",
      value: ctx.config.imageVision ? "on" : "off",
      cycle: ["on", "off"],
      hint: "on: reading an image attaches the picture itself to the result so the model analyses its content with its vision tower (needs a multimodal model). off: text-only summary of dimensions and colors.",
    },
    save: (fields, config) => {
      const field = fields.find((candidate) => candidate.key === "imageVision");
      if (!field) return undefined;
      const value = field.value.trim().toLowerCase();
      if (value !== "on" && value !== "off") return "Image vision must be 'on' or 'off'.";
      config.imageVision = value === "on";
      return undefined;
    },
  });
}
