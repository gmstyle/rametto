#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
target="$root/.demo/rametto-demo"
force=0
if [ "${1:-}" = "--force" ]; then
  force=1
elif [ -n "${1:-}" ]; then
  target="$1"
  if [ "${2:-}" = "--force" ]; then
    force=1
  fi
fi

if [ -e "$target" ]; then
  if [ "$force" -ne 1 ]; then
    echo "target already exists: $target (use --force to recreate)" >&2
    exit 1
  fi
  rm -rf "$target"
fi

mkdir -p "$target"
cd "$target"

git init -q -b main
git config user.name "Rametto Demo"
git config user.email "demo@rametto.invalid"
git config commit.gpgsign false

commit() {
  local date="$1"
  local message="$2"
  GIT_AUTHOR_DATE="$date" GIT_COMMITTER_DATE="$date" git commit -q -m "$message"
}

printf '# Rametto demo repository\n\nA synthetic repository for manual testing.\n' > README.md
mkdir -p src docs
printf 'fn main() {\n    println!("hello");\n}\n' > src/main.rs
printf 'hello\n' > docs/notes.md
printf '*.log\nbuild/\n' > .gitignore
git add .
commit "2026-01-01T10:00:00Z" "Initial commit"

printf 'hello\nworld\n' > docs/notes.md
printf 'fn main() {\n    println!("hello from Rametto");\n}\n' > src/main.rs
git add docs/notes.md src/main.rs
commit "2026-01-02T10:00:00Z" "Update greeting"

git switch -q -c feature/graph
printf 'pub fn graph() -> &'\''static str {\n    "lanes"\n}\n' > src/graph.rs
git add src/graph.rs
commit "2026-01-03T10:00:00Z" "Add graph module"

git switch -q main
printf '## License\n\nGPL-3.0-or-later\n' >> README.md
git add README.md
commit "2026-01-04T10:00:00Z" "Document license"

GIT_AUTHOR_DATE="2026-01-05T10:00:00Z" GIT_COMMITTER_DATE="2026-01-05T10:00:00Z" \
  git merge -q --no-ff feature/graph -m "Merge feature/graph"

git tag v0.1.0
git tag -a v0.1.0-demo -m "Annotated demo tag" HEAD~1

git branch old-idea HEAD~2
git update-ref refs/remotes/origin/main HEAD
git update-ref refs/remotes/origin/feature/graph feature/graph

printf 'staged change\n' >> docs/notes.md
git add docs/notes.md
printf 'unstaged change\n' >> src/main.rs
printf 'untracked file\n' > scratch.txt
printf 'binary\0data\n' > binary.dat
printf 'no trailing newline' > no-newline.txt

echo "created demo repository at $target"
