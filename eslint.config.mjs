import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

const config = [
  ...nextVitals,
  ...nextTypescript,
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      "tmp/**",
      "original-bbl-configs/**",
      "slicer-configs/**",
      "next-env.d.ts",
    ],
  },
];

export default config;
