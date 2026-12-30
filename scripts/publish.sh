#!/usr/bin/env bash
## @file publish.sh
## @brief Проверяет пакеты и публикует выпуск после успешной сборки на всех платформах.
## @pre Задача Desktop запущена для слияния в main и получила шесть установщиков.
set -euo pipefail
[[ "$GITHUB_EVENT_NAME" == push && "$GITHUB_REF" == refs/heads/main ]] || exit 1
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 1
[[ "$(git rev-parse HEAD)" == "$GITHUB_SHA" ]] || exit 1
tag="v$VERSION"

# A failed-job rerun may have kept a plan from before another merge landed.
if git show-ref --verify --quiet "refs/tags/$tag"; then
  [[ "$(git rev-list -1 "$tag")" == "$GITHUB_SHA" ]] || {
    echo "$tag already belongs to another commit." >&2
    exit 1
  }
fi
[[ "$(node scripts/release.ts version)" == "$VERSION" ]] || exit 1
(cd packages && sha256sum --check SHA256SUMS)

create_draft=true
if existing=$(gh release view "$tag" --json isDraft,targetCommitish); then
  if [[ "$(jq -r '.isDraft' <<<"$existing")" == false ]]; then
    echo "$tag has already been published."
    exit 0
  fi
  # Only resume a draft created for this exact revision.
  if [[ "$(jq -r '.targetCommitish' <<<"$existing")" != "$GITHUB_SHA" ]]; then
    echo "::error::Draft $tag belongs to a different commit. Finish its original run, then rerun this workflow from the planning step."
    exit 1
  fi
  create_draft=false
fi

# The plan intentionally keeps HEAD's original tag on a rerun. Check all
# stable tags before modifying a draft or creating a release marked Latest.
node scripts/release.ts assert-latest "$VERSION"
if [[ "$create_draft" == true ]]; then
  gh release create "$tag" --draft --target "$GITHUB_SHA" \
    --title "Elphgram Nova $VERSION" --generate-notes
fi

cd packages
gh release upload "$tag" elphgram-* SHA256SUMS --clobber
assets=$(gh release view "$tag" --json assets --jq '.assets')
[[ "$(jq length <<<"$assets")" == 7 ]] || exit 1
for file in elphgram-* SHA256SUMS; do
  digest=$(jq -r --arg file "$file" '.[] | select(.name == $file) | .digest' <<<"$assets")
  [[ "$digest" == "sha256:$(sha256sum "$file" | cut -d' ' -f1)" ]] || {
    echo "GitHub digest mismatch: $file" >&2
    exit 1
  }
done
gh release edit "$tag" --draft=false --latest
