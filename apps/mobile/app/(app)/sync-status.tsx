import { StaffGuard } from "../../src/auth/guards";
import { SyncDetailsScreen } from "../../src/sync/SyncDetailsScreen";

export default function SyncStatusRoute() {
  return (
    <StaffGuard>
      <SyncDetailsScreen />
    </StaffGuard>
  );
}
