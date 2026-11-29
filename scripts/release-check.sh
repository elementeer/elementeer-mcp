#!/bin/bash
# SkillWeave Release Gate — tag version check
# Enforces: all required .version.yaml locations match package.json
#           new tag > existing tag on origin (semver)
#           tag does NOT already exist on origin (unless --force)
# Usage: bash scripts/release-check.sh [--force]
#
# A workflow_dispatch backfills an existing tag (A3). On that path the workflow
# passes the dispatched tag in RELEASE_TAG, so the gate never derives the tag
# from GITHUB_REF (which is the default branch on a dispatch). The version-sync
# comparison runs against that passed tag. The "tag does not exist on origin"
# and "newer than every existing tag" checks are skipped, because a backfill of
# an existing release violates both by definition; the workflow's own "Verify
# the release tag exists on origin" step is the existence gate. A tag push or
# tag create keeps the original behaviour unchanged.

set -euo pipefail

FORCE=""
for arg in "$@"; do
    case "$arg" in
        --force)
            FORCE="--force"
            ;;
        --pre-build|--post-build)
            ;;
        *)
            echo "Unknown argument: $arg" >&2
            exit 2
            ;;
    esac
done

# A manual dispatch is the only mode that supplies the tag explicitly; on a tag
# push or create GITHUB_EVENT_NAME is not "workflow_dispatch" and the tag is
# derived from GITHUB_REF when it is a tag ref (refs/tags/...). On branch pushes
# (e.g. release-gate.yml on push to main) GITHUB_REF is refs/heads/..., so we
# run version-sync check without check-tag or origin tag existence checks.
IS_DISPATCH=0
if [ "${GITHUB_EVENT_NAME:-}" = "workflow_dispatch" ]; then
    IS_DISPATCH=1
fi

IS_TAG_REF=0
case "${GITHUB_REF:-}" in
    refs/tags/*)
        IS_TAG_REF=1
        ;;
esac

PUSHED_TAG=""
if [ "$IS_DISPATCH" -eq 1 ]; then
    PUSHED_TAG="${RELEASE_TAG:-}"   # v2.5.0, from the dispatch input
    if [ -z "$PUSHED_TAG" ]; then
        echo "❌ RELEASE_TAG is empty on a workflow_dispatch" >&2
        echo "   The workflow must pass the dispatch tag; refusing to guess from GITHUB_REF." >&2
        exit 1
    fi
    TAG_VER="${PUSHED_TAG#v}"
    echo "  version-sync:"
    if ! python3 scripts/version-sync.py check-tag "$TAG_VER"; then
        echo "❌ VERSION SYNC FAILED: locations drifted or source_of_truth != tag"
        exit 1
    fi
elif [ "$IS_TAG_REF" -eq 1 ]; then
    PUSHED_TAG="${GITHUB_REF#refs/tags/}"  # v2.5.0
    TAG_VER="${PUSHED_TAG#v}"              # 2.5.0
    echo "  version-sync:"
    if ! python3 scripts/version-sync.py check-tag "$TAG_VER"; then
        echo "❌ VERSION SYNC FAILED: locations drifted or source_of_truth != tag"
        exit 1
    fi
else
    echo "  version-sync:"
    if ! python3 scripts/version-sync.py check; then
        echo "❌ VERSION SYNC FAILED: required version locations drifted"
        exit 1
    fi
fi

PKG_VER=$(python3 -c "import json; print(json.load(open('package.json'))['version'])" 2>/dev/null || echo "MISSING")

echo "  package.json:     $PKG_VER"

TAG="v$PKG_VER"
TAG="${PUSHED_TAG:-$TAG}"
echo "  tag:              $TAG"

# 3. Check tag on origin (Forgejo source of truth)
ORIGIN_URL=$(git remote get-url origin 2>/dev/null || echo "")
echo "  origin:           $ORIGIN_URL"

# Fetch tags silently
git fetch origin --tags --quiet 2>/dev/null || true

# A manual dispatch backfills an existing tag (A3): the tag exists on origin by
# definition, so it must not be required to be absent, and it is not a new
# highest version. Similarly, on a branch ref (release-gate.yml on main) there is
# no release tag being pushed. On a CI tag-push/tag-create event in release.yml,
# the pushed tag already exists on origin by definition, so only local pre-push
# runs enforce absence on origin.
if [ "$IS_DISPATCH" -eq 1 ]; then
    echo "  origin checks:    skipped (dispatch backfills existing tag $TAG)"
elif [ "$IS_TAG_REF" -eq 0 ]; then
    echo "  origin checks:    skipped (non-tag ref ${GITHUB_REF:-local})"
else
    if [ "${GITHUB_ACTIONS:-}" = "true" ] || [ "${CI:-}" = "true" ]; then
        echo "  origin absent:    skipped (CI tag event for $TAG)"
    else
        # Does tag already exist on origin?
        if git ls-remote --tags origin "refs/tags/$TAG" | grep -q "$TAG"; then
            if [ "$FORCE" = "--force" ]; then
                echo "⚠️  Tag $TAG already exists on origin — --force allowed, will overwrite"
            else
                echo "❌ Tag $TAG already exists on origin"
                echo "   Use --force to overwrite, or bump version higher"
                exit 1
            fi
        fi
    fi

    # Does a LOWER or EQUAL tag already exist on origin? (only warn if force)
    HIGHEST_TAG=$(git tag -l 'v[0-9]*' --sort=-version:refname | head -1)
    if [ -n "$HIGHEST_TAG" ]; then
        HIGHEST_NUM=$(echo "$HIGHEST_TAG" | sed 's/^v//')
        CURRENT_NUM="$PKG_VER"
        if [ "$(printf '%s\n%s' "$HIGHEST_NUM" "$CURRENT_NUM" | sort -V | tail -1)" = "$HIGHEST_NUM" ] && [ "$HIGHEST_NUM" != "$CURRENT_NUM" ]; then
            echo "⚠️  Highest origin tag: $HIGHEST_TAG — your $TAG is lower"
            echo "   Are you releasing on a different repo clone? Check origin."
        fi
    fi
fi

# 4. GitHub mirror check (secondary — warn only)
#
# `grep -c` already prints 0 when nothing matches — it just exits 1 while
# doing so. The old `|| echo "0"` therefore appended a SECOND zero, and the
# variable held "0\n0". Every release run then printed
#   release-check.sh: line 59: [: 0 0: integer expected
# because `[` cannot compare a two-line value. Harmless in effect (an errored
# `[` counts as false inside `if`, so the check silently did nothing), but it
# was noise in every single run and the check itself never actually ran.
# `|| true` keeps grep's own 0 and swallows only the exit status.
GITHUB_URL=$(git remote get-url origin 2>/dev/null | grep -c "github" || true)
if [ "${GITHUB_URL:-0}" -gt 0 ]; then
    echo "⚠️  Remote origin points to GitHub, not Forgejo!"
    echo "   Forgejo (git.langevc.com) is the source of truth."
    echo "   Tag pushes should go to Forgejo first, then mirror to GitHub."
fi

echo "✅ Release check passed: $TAG ready"
