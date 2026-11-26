import logo from "./assets/technovalens-logo.webp";

export default function BrandLogo({ className }) {
  return (
    <img
      className={className}
      src={logo}
      width={778}
      height={462}
      alt="TechNovaLens — See Beyond Data"
    />
  );
}
