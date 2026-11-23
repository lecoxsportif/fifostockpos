// The tests run in a fixed zone where the local day is not the UTC day (UTC+13 in November):
// a page that showed UTC would fail them.
process.env.TZ = "Pacific/Auckland";

import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(cleanup);
