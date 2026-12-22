// Bun bundles CSS modules, mapping each class name to a scoped one.
declare module "*.module.css" {
  const classes: Readonly<Record<string, string>>;
  export default classes;
}

declare module "*.css";
