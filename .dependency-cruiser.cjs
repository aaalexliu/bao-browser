const products = {
  desktop: "desktop/src/",
  extension: "extension/src/",
};

module.exports = {
  forbidden: [
    ...Object.entries(products).map(([owner, root]) => ({
      name: `no-${owner}-cross-product-imports`,
      severity: "error",
      comment: "Products may share contracts, but must not import each other's implementation.",
      from: { path: `^${root}` },
      to: { path: `^(?:${Object.values(products).filter((other) => other !== root).join("|")})` },
    })),
    {
      name: "no-shared-runtime-to-products",
      severity: "error",
      from: { path: "^shared/" },
      to: { path: `^(?:${Object.values(products).join("|")})`, dependencyTypesNot: ["type-only"] },
    },
    {
      name: "no-domain-to-views",
      severity: "error",
      from: { path: "^desktop/src/v1/" },
      to: { path: "^desktop/src/app/browser/(views|view-types)\\.ts$" },
    },
  ],
  options: {
    includeOnly: "^(desktop/src|extension/src|shared)/",
    exclude: "\\.test\\.tsx?$",
    doNotFollow: { path: "node_modules" },
    tsConfig: { fileName: "tsconfig.desktop.json" },
    tsPreCompilationDeps: true,
    baseline: { staleEntriesSeverity: "error" },
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "require", "node", "default"] },
  },
};
