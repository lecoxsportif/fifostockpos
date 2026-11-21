import { RoleSchema } from "@fifostockpos/shared";

export default function Home() {
  return (
    <main>
      <h1>FIFO Stock &amp; POS Admin</h1>
      <p>Roles: {RoleSchema.options.join(", ")}</p>
    </main>
  );
}
