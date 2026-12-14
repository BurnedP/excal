# Draft upstream issue for Vello (not filed)

Agustin decides whether and when to file this. Version checked: `vello`
and `vello_encoding` 0.12.0 (`vello_encoding/src/image_cache.rs`,
`vello_encoding/src/resolve.rs`), as used by Oxreact 0.6.1. File it only
together with, or after, the Oxreact report
(`oxreact-scaled-clear-atlas.md`): Oxreact's use of the atlas is the main
fault, this is the part that makes it silent.

---

**Title:** A full image atlas evicts once per resolve and then drops images without a trace

**What happens**

`Resolver::resolve_pending_images` places each pending image with
`ImageCache::get_or_insert`. When that fails it calls
`evict_stale_entries`, which runs at most once per resolve
(`evicted_in_resolve != 0` returns false), then `bump_size`, which stops at
`MAX_ATLAS_SIZE` (8192). After that the image gets `xy = None` and is not
drawn. Nothing is logged above `debug`, and the caller cannot tell.

In Oxreact, a canvas submit draws its previous bitmap (2880x1730 at
display scale 2) and then about 35 small cached canvases. The large image
comes first, uses the room the single eviction freed, and every small image
after it is dropped. The same order repeats on the next frame, so the
small images never appear again although most atlas slots hold images
that no scene uses any more (they are only one or two generations old).

**Suggestions**

- Allow eviction again after an allocation fails in the same resolve, as
  long as entries older than the current generation remain.
- Return or count the images that did not fit (for example in `Images`),
  so a renderer can fall back or warn. A `log::warn!` once per image id
  would already have saved us a day.
- Consider placing large images first, or evicting by size, so one large
  image cannot starve all the small ones.

**Evidence**

Excalidraw on Oxreact 0.6.1 at display scale 2, Intel Iris Xe and NVIDIA
RTX 3070: after 35 rectangles and Escape, 35 of 35 rectangles draw
nothing, on both Vulkan and GLES. When the page stops sending the large
image (identity-transform clears), 0 of 35. Details and bench in the
excal repo, `docs/zenbook-intel.md`.
