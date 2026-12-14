// The update gate (UpdateGate project): a small Cloudflare Worker in front of the private powerbeat-x-releases
// repo. It serves the list of withdrawn licences to anyone, and the update files only to a valid licence key.
// (A file of its own, so the scrambled licence code can require it and a build can find the string.)
const UPDATE_GATE_URL = "https://update-gate.update-gate.workers.dev";

module.exports = { UPDATE_GATE_URL };
