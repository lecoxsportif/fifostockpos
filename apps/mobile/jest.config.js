module.exports = {
  preset: "jest-expo",
  testMatch: ["<rootDir>/**/*.test.{ts,tsx}"],
  testTimeout: 15000,
  globalSetup: "<rootDir>/jest.global-setup.js",
};
