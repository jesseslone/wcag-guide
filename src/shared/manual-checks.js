// What automated rules cannot judge. A person checks these on each page
// template; together with axe's results they make a WCAG 2.1 AA review.
export const manualChecks = Object.freeze([
  { id: "keyboard", title: "Keyboard", criteria: ["2.1.1", "2.1.2"], how: "Use the page with Tab, Shift+Tab, Enter, Space and the arrow keys only. Everything works, and nothing traps focus." },
  { id: "focus", title: "Focus order and visibility", criteria: ["2.4.3", "2.4.7"], how: "Focus moves in reading order and is always visible." },
  { id: "alt-text", title: "Quality of text alternatives", criteria: ["1.1.1"], how: "Alt text says what each image is for; decorative images are silent." },
  { id: "media", title: "Captions and transcripts", criteria: ["1.2.1", "1.2.2", "1.2.5"], how: "Video has accurate captions and audio description; audio has a transcript." },
  { id: "forms", title: "Form errors", criteria: ["3.3.1", "3.3.3"], how: "Submit forms with mistakes. Each error is named in text, next to its field, with how to fix it." },
  { id: "reflow", title: "Zoom and reflow", criteria: ["1.4.4", "1.4.10"], how: "At 200% zoom and at 320px wide, nothing is cut off and nothing needs sideways scrolling." },
  { id: "meaning", title: "Meaning without color, sound or shape", criteria: ["1.3.3", "1.4.1"], how: "Instructions and states do not rely on color, position or sound alone." },
  { id: "headings", title: "Headings and labels", criteria: ["2.4.6", "1.3.1"], how: "Headings outline the page, and labels say what each control is." },
  { id: "documents", title: "Documents", criteria: ["1.1.1", "1.3.1"], how: "Linked PDFs and Office files are tagged, have a reading order, and meet the same rules as pages." }
]);
