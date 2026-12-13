import { siAnthropic, siDeepseek, siGooglegemini, siMeta, siMinimax, siMistralai, siMoonshotai, siNvidia, siPerplexity, siQwen } from "simple-icons";

// Marks simple-icons lacks: OpenAI left under its brand policy, xAI and Z.ai were never added. Paths on a 24 by 24 viewbox.
const zaiPath = "M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z";
const xaiPath = "M6.469 8.776L16.512 23h-4.464L2.005 8.776H6.47zm-.004 7.9l2.233 3.164L6.467 23H2l4.465-6.324zM22 2.582V23h-3.659V7.764L22 2.582zM22 1l-9.952 14.095-2.233-3.163L17.533 1H22z";
const openaiPath = "M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z";

// One entry per OpenRouter model author, keyed by the segment before the slash in a model ID.
// Icons are simple-icons paths on a 24 by 24 viewbox. Colors are brand colors; ink-like labs read a token from index.css
// so they follow the theme (the gray labs sit on one lightness ladder per theme).
const labs = {
  anthropic: { label: "Anthropic", color: "#d97757", path: siAnthropic.path },
  openai: { label: "OpenAI", color: "var(--lab-openai)", path: openaiPath },
  google: { label: "Google", color: "#4285f4", path: siGooglegemini.path },
  "x-ai": { label: "xAI", color: "var(--lab-xai)", path: xaiPath },
  "meta-llama": { label: "Meta", color: "#0467df", path: siMeta.path },
  mistralai: { label: "Mistral", color: "#fa520f", path: siMistralai.path },
  deepseek: { label: "DeepSeek", color: "#5786fe", path: siDeepseek.path },
  qwen: { label: "Qwen", color: "#6950ef", path: siQwen.path },
  moonshotai: { label: "Moonshot", color: "var(--lab-moonshot)", path: siMoonshotai.path },
  "z-ai": { label: "Z.ai", color: "var(--lab-zai)", path: zaiPath },
  minimax: { label: "MiniMax", color: "#e73562", path: siMinimax.path },
  perplexity: { label: "Perplexity", color: "#1fb8cd", path: siPerplexity.path },
  nvidia: { label: "NVIDIA", color: "#76b900", path: siNvidia.path },
} as const satisfies Record<string, { label: string; color: string; path: string }>;

// Label, color, and icon path for a lab. Colors are CSS color values, so `var(--codex)` is one of them; SVG fills and the
// chart accept it. Unknown labs keep their ID, take the Frei green, and get no icon.
export function labInfo(lab: string): { label: string; color: string; path: string | null } {
  return labs[lab as keyof typeof labs] ?? { label: lab, color: "var(--brand)", path: null };
}

// A catalog label without its lab prefix: "OpenAI: GPT-6 Astra" becomes "GPT-6 Astra". Labels without a prefix stay whole.
export function labelWithoutLab(label: string) {
  const colon = label.indexOf(": ");
  return colon < 0 ? label : label.slice(colon + 2);
}

// The model slug without its lab prefix or OpenRouter's "~" alias mark: anthropic/claude-fable-5.1 becomes claude-fable-5.1.
export function modelName(model: string) {
  const id = model.replace(/^~/, "");
  const slash = id.indexOf("/");
  return slash > 0 ? id.slice(slash + 1) : id;
}

// A readable name built from the slug, for a model the catalog does not list: qwen3.5-coder becomes "Qwen3.5 Coder",
// gpt-5.4 becomes "GPT 5.4".
export function modelTitle(model: string) {
  return modelName(model).split("-").filter(Boolean)
    .map((word) => (/^gpt$/i.test(word) ? "GPT" : word.charAt(0).toUpperCase() + word.slice(1))).join(" ");
}

// Model IDs ordered by display name with each family's newest version first: "Claude Fable Latest", "Claude Fable 5.2",
// "Claude Fable 5.1", "Claude Fable 5", then the next family. A family is the name without its trailing version or "Latest".
export function newestFirst(ids: readonly string[], name: (id: string) => string) {
  const parts = (id: string) => {
    const match = /^(.*?)\s+(Latest|\d+(?:\.\d+)*)$/.exec(name(id));
    return match ? { family: match[1] ?? "", version: match[2] ?? "" } : { family: name(id), version: "" };
  };
  const older = (x: string, y: string) => (x === y ? 0 : x === "Latest" ? 1 : y === "Latest" ? -1 : x.localeCompare(y, undefined, { numeric: true }));
  return [...ids].sort((a, b) => {
    const left = parts(a);
    const right = parts(b);
    return left.family.localeCompare(right.family) || older(right.version, left.version);
  });
}

// The lab segment of an OpenRouter model ID, without the "~" alias mark, or null for a legacy ID without one.
export function modelLab(model: string) {
  const id = model.replace(/^~/, "");
  const slash = id.indexOf("/");
  return slash > 0 ? id.slice(0, slash) : null;
}
