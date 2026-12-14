// javascript-obfuscator settings for the paid edition's licence code (scripts/build-edition.js scrambles it with them),
// so the checks are much harder to find and edit.
const strong = {
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.75,
  deadCodeInjection: true,
  deadCodeInjectionThreshold: 0.3,
  identifierNamesGenerator: "hexadecimal",
  selfDefending: true,
  splitStrings: true,
  splitStringsChunkLength: 6,
  stringArray: true,
  stringArrayEncoding: ["base64"],
  stringArrayThreshold: 1,
};

module.exports = {
  strong: { ...strong, target: "node" },
  "strong-browser": { ...strong, target: "browser" },
  light: { target: "node", compact: true, identifierNamesGenerator: "hexadecimal", stringArray: true, stringArrayEncoding: ["base64"], stringArrayThreshold: 0.75 },
};
