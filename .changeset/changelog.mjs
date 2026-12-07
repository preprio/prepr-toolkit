/**
 * Changelog lines for `changeset version`.
 *
 * Same as the default generator minus the commit hash prefix: entries in
 * CHANGELOG.md are written for consumers, and a short hash in front of every
 * line adds nothing for them. Multi-line summaries keep their indentation so a
 * changeset can hold nested bullets or a code block.
 */
const changelogFunctions = {
  getReleaseLine: async (changeset) => {
    const [firstLine, ...rest] = changeset.summary
      .split('\n')
      .map((line) => line.trimEnd());
    const indented = rest.map((line) => (line ? `  ${line}` : ''));
    return [`- ${firstLine}`, ...indented].join('\n');
  },
  // The only released package has no workspace dependencies, so there are
  // never dependency-only bumps to report.
  getDependencyReleaseLine: async () => '',
};

export default changelogFunctions;
