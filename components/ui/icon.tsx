import { cn } from "@/lib/utils";

// Glyphes de la police système "Segoe Fluent Icons" (Windows 11) ; les mêmes
// codepoints existent dans "Segoe MDL2 Assets" (Windows 10), utilisée en repli.
const GLYPHS = {
  terminal: "\uE756", // CommandPrompt
  folder: "\uE8B7", // Folder
  file: "\uE7C3", // Page
  link: "\uE71B", // Link
  star: "\uE735", // FavoriteStarFill
  starOutline: "\uE734", // FavoriteStar
  key: "\uE8D7", // Permissions
  settings: "\uE713", // Setting
  history: "\uE81C", // History
  close: "\uE711", // Cancel
  delete: "\uE74D", // Delete
  copy: "\uE8C8", // Copy
  check: "\uE73E", // CheckMark
  up: "\uE74A", // Up
  upload: "\uE898", // Upload
  download: "\uE896", // Download
  info: "\uE946", // Info
  plug: "\uE839", // Ethernet
} as const;

export type IconName = keyof typeof GLYPHS;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block shrink-0 font-icon leading-none select-none", className)}
    >
      {GLYPHS[name]}
    </span>
  );
}
