// Dates on screen are formatted in the phone's local time zone. The tests that read
// them expect UTC (Ghana has no offset), so the whole run is pinned to it. Setting
// process.env.TZ inside a test file does not reach the real process under Jest.
module.exports = async () => {
  process.env.TZ = "UTC";
};
