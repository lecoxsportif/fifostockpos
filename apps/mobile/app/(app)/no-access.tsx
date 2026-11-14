import { NoAccessGuard } from "../../src/auth/guards";
import { NoAccessScreen } from "../../src/auth/NoAccessScreen";

export default function NoAccess() {
  return (
    <NoAccessGuard>
      <NoAccessScreen />
    </NoAccessGuard>
  );
}
