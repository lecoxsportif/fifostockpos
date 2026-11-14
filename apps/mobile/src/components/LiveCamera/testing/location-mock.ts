/**
 * Hand-written replacement for `expo-location`. Use with:
 *   jest.mock("expo-location", () => require("./testing/location-mock").expoLocationMock);
 */
export type LocStatus = "granted" | "denied" | "undetermined";

let status: LocStatus = "granted";

const response = () => ({
  status,
  granted: status === "granted",
  canAskAgain: status !== "denied",
  expires: "never",
});

const defaultGet = async () => response();
const defaultRequest = async () => {
  if (status === "undetermined") status = "granted";
  return response();
};
export const getForegroundPermissionsAsync = jest.fn(defaultGet);
export const requestForegroundPermissionsAsync = jest.fn(defaultRequest);
export const getCurrentPositionAsync = jest.fn();
export const getLastKnownPositionAsync = jest.fn();
export const requestBackgroundPermissionsAsync = jest.fn();

export const position = (latitude: unknown, longitude: unknown) => ({
  coords: { latitude, longitude, accuracy: 20 },
  timestamp: 0,
});

export const Accuracy = {
  Lowest: 1,
  Low: 2,
  Balanced: 3,
  High: 4,
  Highest: 5,
  BestForNavigation: 6,
};

export function setLocationStatus(next: LocStatus) {
  status = next;
}

export function resetLocationMock() {
  status = "granted";
  getForegroundPermissionsAsync.mockReset().mockImplementation(defaultGet);
  requestForegroundPermissionsAsync
    .mockReset()
    .mockImplementation(defaultRequest);
  requestBackgroundPermissionsAsync.mockReset();
  getCurrentPositionAsync.mockReset();
  getLastKnownPositionAsync.mockReset();
  getCurrentPositionAsync.mockResolvedValue(position(5.6037, -0.187));
  getLastKnownPositionAsync.mockResolvedValue(null);
}

export const expoLocationMock = {
  getForegroundPermissionsAsync,
  requestForegroundPermissionsAsync,
  requestBackgroundPermissionsAsync,
  getCurrentPositionAsync,
  getLastKnownPositionAsync,
  Accuracy,
};
