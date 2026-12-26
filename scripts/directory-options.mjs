// Countries and categories of the company directory (/startups). Shared by the
// page build (build-directory.mjs) and the form (functions/api/directory-inquiry.js).
// Categories are the site's own (CATEGORIES in weekly-content-agent.mjs).

export const COUNTRIES = {
  argentina: { en: "Argentina", es: "Argentina" },
  belice: { en: "Belize", es: "Belice" },
  bolivia: { en: "Bolivia", es: "Bolivia" },
  brasil: { en: "Brazil", es: "Brasil" },
  chile: { en: "Chile", es: "Chile" },
  colombia: { en: "Colombia", es: "Colombia" },
  "costa-rica": { en: "Costa Rica", es: "Costa Rica" },
  cuba: { en: "Cuba", es: "Cuba" },
  ecuador: { en: "Ecuador", es: "Ecuador" },
  "el-salvador": { en: "El Salvador", es: "El Salvador" },
  guatemala: { en: "Guatemala", es: "Guatemala" },
  haiti: { en: "Haiti", es: "Haití" },
  honduras: { en: "Honduras", es: "Honduras" },
  mexico: { en: "Mexico", es: "México" },
  nicaragua: { en: "Nicaragua", es: "Nicaragua" },
  panama: { en: "Panama", es: "Panamá" },
  paraguay: { en: "Paraguay", es: "Paraguay" },
  peru: { en: "Peru", es: "Perú" },
  "puerto-rico": { en: "Puerto Rico", es: "Puerto Rico" },
  "republica-dominicana": { en: "Dominican Republic", es: "República Dominicana" },
  uruguay: { en: "Uruguay", es: "Uruguay" },
  venezuela: { en: "Venezuela", es: "Venezuela" },
};

export const CATEGORIES = {
  lab: { en: "Lab-Grown", es: "Cultivado en Lab", emoji: "🧬" },
  regen: { en: "Regenerative", es: "Regenerativo", emoji: "🌱" },
  insects: { en: "Insect Protein", es: "Proteína de Insectos", emoji: "🦗" },
  tech: { en: "Food Tech", es: "Tecnología Alimentaria", emoji: "🤖" },
  water: { en: "Water", es: "Agua", emoji: "💧" },
  ancestral: { en: "Ancestral", es: "Ancestral", emoji: "🌽" },
};
