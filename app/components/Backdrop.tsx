// The fixed atmosphere behind every page: deep-green glow bottom-left and top-right, grid lines, slow drifting light.
export default function Backdrop() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-black">
      <div
        className="absolute -left-[20%] top-[10%] h-[85vh] w-[85vw] rounded-full opacity-90 blur-[90px]"
        style={{ background: "radial-gradient(closest-side, #0f6a4c 0%, #0a3d2e 45%, transparent 75%)", animation: "drift 18s ease-in-out infinite", willChange: "transform" }}
      />
      <div
        className="absolute -right-[25%] -top-[20%] h-[70vh] w-[70vw] rounded-full opacity-60 blur-[100px]"
        style={{ background: "radial-gradient(closest-side, #0c4f3a 0%, #062a20 50%, transparent 78%)", animation: "drift 24s ease-in-out -6s infinite", willChange: "transform" }}
      />
      <div className="gridlines absolute inset-0" />
      <div className="absolute inset-x-0 bottom-0 h-64 bg-gradient-to-t from-black to-transparent" />
    </div>
  );
}
