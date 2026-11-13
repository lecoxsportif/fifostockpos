import { render, screen } from "@testing-library/react-native";
import Home from "./index";

describe("Home screen", () => {
  it("shows the app name", async () => {
    await render(<Home />);
    expect(screen.getByText("FIFO Stock & POS")).toBeTruthy();
  });
});
