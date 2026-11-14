import { RootGate } from "../src/auth/guards";
import { getAuthService } from "../src/runtime";

export default function RootLayout() {
  return <RootGate service={getAuthService()} />;
}
