declare module 'sites:assets' {
  const files: Record<string, { bytes: string; type: string } | undefined>;
  export default files;
}
