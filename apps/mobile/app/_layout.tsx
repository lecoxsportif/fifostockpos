import { RootGate } from "../src/auth/guards";
import { getAuthService, getPushDevice } from "../src/runtime";

export default function RootLayout() {
  return <RootGate service={getAuthService()} pushDevice={getPushDevice()} />;
}
