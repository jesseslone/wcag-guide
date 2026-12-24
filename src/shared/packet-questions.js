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
  },
  "screen-reader": {
    criteria: ["1.3.2", "1.3.1", "2.4.4", "4.1.2"],
    question: "read is what a simulated screen reader says from the top of the page down, with the picture that shows each place. Compare it with the pictures, one question at a time, and report every problem, not only the first. 1. Order: is a line read where it makes no sense? 2. Names: is a button, link, field or informative image read with no name, or a link whose purpose is unclear even with the lines around it? 3. Roles: does something look like a button, link, field or heading in the picture, but is read as plain text with no such word before it? 4. Hidden: does shown_but_hidden_from_screen_readers hold something a listener needs and is not told in read? Not problems: text marked not visible that helps a listener, such as a skip link; decoration that is hidden; a menu read before the main content. This check does not read what is in this_check_cannot_read, or text added by CSS, so never call those missing. If read_to_the_end is false, judge only what was read."
  }
};

export function packetQuestion(checkId) {
  return questions[checkId] ?? { criteria: [], question: "" };
}
