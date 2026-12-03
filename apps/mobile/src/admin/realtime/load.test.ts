import { RealtimeClient } from "@supabase/realtime-js";

describe("@supabase/realtime-js under jest-expo", () => {
  it("loads and builds a client without a socket", () => {
    const client = new RealtimeClient("ws://localhost:54321/realtime/v1", {
      params: { apikey: "x" },
      heartbeatIntervalMs: 25_000,
    });
    expect(typeof client.channel).toBe("function");
    expect(client.getChannels()).toHaveLength(0);
  });
});
