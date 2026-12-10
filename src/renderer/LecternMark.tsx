const full = new URL("../../build/icons/256x256.png", import.meta.url).href;
// The same artwork at 64 px, for places that show it at 32 px or less (2x screens). Every size uses the
// detailed book; there is no simplified small variant.
const compact = new URL("../../build/icons/64x64.png", import.meta.url).href;

/** The app icon; `small` for places that show it at 32 px or less, such as the sidebar. */
export function LecternMark({ className, small = false }: { className: string; small?: boolean }) {
  return <img className={className} src={small ? compact : full} alt="" draggable={false} />;
}
