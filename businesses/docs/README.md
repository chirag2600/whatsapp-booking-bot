# Business documents

Each folder here holds Markdown documents for one business (the folder name is the business `id`).
The agent searches them with the `search_business_info` tool, alongside the business profile in
`businesses/<id>.json`.

- Split documents with `## ` headings. Each section becomes one searchable chunk, and its id
  (`file#heading`) is what the agent cites.
- Write facts plainly, one topic per section. Prices, policies and timings written here are what the
  agent is allowed to say; if something isn't here or in the profile, the agent says it doesn't know
  and alerts the staff.
- The files in this repository are sample content for the demo businesses.
