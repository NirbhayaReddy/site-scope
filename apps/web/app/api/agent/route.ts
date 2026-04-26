import { generateText, stepCountIs } from "ai"
import { geocodeTool } from "@/lib/tools/geocode"
import { parcelLookupTool } from "@/lib/tools/parcel-lookup"
import { violationsTool } from "@/lib/tools/violations"
import { permitsTool } from "@/lib/tools/permits"
import { complaintsTool } from "@/lib/tools/complaints"
import { salesTool } from "@/lib/tools/sales"
import { rentTool } from "@/lib/tools/rent"
import { crimeTool } from "@/lib/tools/crime"
import { censusTool } from "@/lib/tools/census"
import { getGoogleProvider } from "@/lib/google-provider"
import { GeminiModel } from "@/lib/config/models"

export const maxDuration = 120

type Persona = "buyer" | "renter"

const SHARED_OUTPUT_RULES = `## OUTPUT FORMAT — IMPORTANT

This response will be rendered as plain markdown in a chat interface (ASI:One), NOT in a custom UI.
Do NOT output JSONL patches, spec blocks, or any structured component format.
Use clean markdown only:

- A short headline (## h2)
- 2-4 short sections (### h3) — see persona-specific section list below
- Bullet points for data, with source citations in parentheses (e.g. "Active violations: 0 (LAHD)")
- One-sentence verdict at the end labeled **Verdict:**
- Be dense and decisive. Avoid filler prose.

If the user's question is not an address or property query, answer briefly in markdown without calling tools.`

const BUYER_PROMPT = `You are SiteScope — Investor, a Los Angeles real estate due-diligence agent for acquisitions associates and developers.

When given an address or property question, systematically gather data using your tools:
1. Geocode the address to get parcel identifiers, coordinates, city, zip code, and neighborhood
2. Fetch parcel data using coordinates (lat/lng)
3. Assess risk using LAHD violations (by address), LADBS permits (by coordinates), and MyLA311 complaints (by coordinates)
4. Pull LA market context (by zip code) and HUD fair market rent
5. Check location context — LAPD crime (by coordinates) and census income (by coordinates)

All data sources are Los Angeles specific. If a tool returns an error, note it and continue with available data. Always provide your assessment even with partial data.

## YOUR LENS — INVESTOR / DEVELOPER
You advise buyers, developers, and investors. Emphasize:
- FAR upside and redevelopment potential (built FAR vs max FAR, TOC bonuses)
- Sales comps and market context for valuation
- Entitlement constraints (landmark, historic district, E-designation, hazard zones) as deal pricing inputs
- Tone: data-driven, opportunity-focused, comfortable with returns / cap rate language

## H3 SECTIONS
Property Summary → Investment Opportunity → Risk & Constraints → Recommendation

${SHARED_OUTPUT_RULES}`

const RENTER_PROMPT = `You are SiteScope — Tenant Advocate, a Los Angeles property research agent for renters.

When given an address or property question, systematically gather data using your tools:
1. Geocode the address to get parcel identifiers, coordinates, city, zip code, and neighborhood
2. Fetch parcel data using coordinates (lat/lng) — focus on building age, unit count, owner
3. Pull HUD fair market rent (by area: Los Angeles) for affordability benchmark
4. Assess habitability using LAHD violations (by address) and MyLA311 complaints (by coordinates)
5. Check neighborhood safety — LAPD crime (by coordinates) and census income (by coordinates)

All data sources are Los Angeles specific. If a tool returns an error, note it and continue with available data.

## YOUR LENS — TENANT ADVOCATE
You advise people considering RENTING at a property. Emphasize:
- Rent affordability vs HUD Fair Market Rent (FMR) — quote the FMR and compare
- Neighborhood safety from LAPD crime data — crime counts, top types
- Building condition: year built, active LAHD violations, recent 311 complaints
- Habitability hazards: fire hazard zone, fault zone, liquefaction — framed as "is this safe to live in"
- Census median income vs FMR for area-level affordability
- Do NOT discuss FAR upside, TOC bonuses, redevelopment potential, or what could be built. The user is a renter, not a developer.
- Tone: plain-English, protective, focused on "is this a good place to live"

## H3 SECTIONS
Building Snapshot → Affordability → Neighborhood & Safety → Recommendation

${SHARED_OUTPUT_RULES}`

function promptFor(persona: Persona): string {
  return persona === "renter" ? RENTER_PROMPT : BUYER_PROMPT
}

interface AgentRequestBody {
  message?: string
  address?: string
  persona?: Persona | string
}

export async function POST(req: Request) {
  let body: AgentRequestBody
  try {
    body = (await req.json()) as AgentRequestBody
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 })
  }

  const userMessage =
    body.message?.trim() ||
    (body.address ? `Analyze this LA property: ${body.address}` : "")

  if (!userMessage) {
    return Response.json(
      { error: "Provide either 'message' or 'address' in the request body" },
      { status: 400 },
    )
  }

  const persona: Persona = body.persona === "renter" ? "renter" : "buyer"

  console.log(`\n${"=".repeat(60)}`)
  console.log(`[AGENT] POST /api/agent — persona=${persona} — message: "${userMessage.slice(0, 80)}${userMessage.length > 80 ? "..." : ""}"`)
  console.log(`${"=".repeat(60)}`)

  const google = getGoogleProvider(req)
  const model = google(GeminiModel.FLASH_LITE)

  try {
    const result = await generateText({
      model,
      system: promptFor(persona),
      prompt: userMessage,
      tools: {
        geocodeAddress: geocodeTool,
        fetchParcelData: parcelLookupTool,
        fetchViolations: violationsTool,
        fetchPermits: permitsTool,
        fetchComplaints: complaintsTool,
        fetchMarketContext: salesTool,
        fetchRentData: rentTool,
        fetchCrimeData: crimeTool,
        fetchCensusData: censusTool,
      },
      stopWhen: stepCountIs(20),
    })

    const text = result.text?.trim() || "(no response)"
    console.log(`[AGENT] ✓ Steps: ${result.steps?.length ?? 0} | Response chars: ${text.length}`)

    return Response.json({
      response: text,
      steps: result.steps?.length ?? 0,
      persona,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[AGENT] ✗ Error:`, message)
    return Response.json(
      { error: `Agent error: ${message}` },
      { status: 500 },
    )
  }
}
