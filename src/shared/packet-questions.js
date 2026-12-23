// What to ask about each kind of packet. Narrow on purpose: only what the
// pictures can show, with the exceptions WCAG makes.
const questions = {
  focus: {
    criteria: ["2.4.7", "2.4.3"],
    question: "Each row is one press of Tab: the same place without focus, then with it. In which rows can you not see where the focus is, because the two pictures look the same? A stop whose picture is \"none\" gets focus with nothing to see, which is also a problem unless it is a frame. Then read the names in order: is any stop so out of place that a person would lose their way or misunderstand the page? An order that only differs from the layout is not a problem."
  },
  reflow: {
    criteria: ["1.4.10"],
    question: "This is the page in a window 320 pixels wide, top to bottom. Is text or a control cut off at the side, overlapping something, or too squeezed to read? Does the page need sideways scrolling (scrolls_sideways) for anything other than a data table, map, diagram, video or code? Those may scroll. The pictures cannot show what the page hides at this width."
  },
  "alt-text": {
    criteria: ["1.1.1"],
    question: "Compare each numbered picture with its entry in the facts. Does the alternative text (alt, or aria_label) say what the picture is there for? alt null means there is none at all, which is a problem unless aria_label is set. An empty alt is right for decoration, or when link_text already says the same, and wrong when the picture carries information or is the only thing in a link. If pictures are hidden behind something else, say unclear."
  }
};

export function packetQuestion(checkId) {
  return questions[checkId] ?? { criteria: [], question: "" };
}
