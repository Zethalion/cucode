# Modulator cucode wrapper

This optional workspace plugin connects cucode's awaitable decision hooks to
[PathGuided Modulator](https://github.com/PathGuided/modulator) v2.

1. Clone Modulator somewhere on disk, for example `tmp/modulator` in this
   repository (the `tmp/` directory is ignored).
2. Set `modulatorPath` in cucode's configuration, or set `MODULATOR_PATH` to that
   checkout. `modulatorRole`, `modulatorMode`, and `modulatorStateDir` are
   optional; state defaults outside the project checkout.
3. Enable the plugin with `/plugins enable modulator`.

The wrapper is disabled by default. It translates `turnStart`, `toolCall`,
`toolResult`, and `finish` events and applies Modulator's input/output
transforms, tool refusals, and finish refusals. Modulator's isolated-review
capability remains disabled until a review runner is supplied.
