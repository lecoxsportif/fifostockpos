import { RoleGroupLayout } from "../../../src/auth/guards";
import { PushRegistration } from "../../../src/notifications/components";
import { getPushRegistrar } from "../../../src/runtime";

export default function AdminLayout() {
  return (
    <>
      <PushRegistration registrar={getPushRegistrar()} />
      <RoleGroupLayout role="admin" />
    </>
  );
}
