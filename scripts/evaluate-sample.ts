/**
 * One-off manual evaluation harness — run a sample candidate through the real
 * LLM pipeline (parse → Copilot SDK session via the configured provider) and
 * print the score + rationale. Does NOT write back to Plane.
 *
 * Usage:
 *   npm run evaluate:sample            # uses .env in the repo root
 *   tsx --env-file=.env scripts/evaluate-sample.ts
 *
 * Iterate on skills/trainee-evaluation/SKILL.md, then re-run to compare outputs.
 */
import path from "node:path";
import pino from "pino";
import { loadConfig } from "../src/config";
import { parseCandidateDescription, scoreToPriority } from "../src/trainee/parse";
import { runTraineeEvaluation } from "../src/trainee/evaluate";

// Real candidate sample (Tawin Moonkongsri) in the Apps Script description_html format.
const SAMPLE_TASK_NAME = "Trainee - Tawin Moonkongsri";
const SAMPLE_DESCRIPTION_HTML =
  "<span><strong>ชื่อ-นามสกุล</strong><br>Tawin Moonkongsri<br><br><strong>อีเมล</strong><br>tothemoon499@gmail.com<br><br><strong>นักศึกษารู้จักบริษัทโปรเกมมิ่งได้อย่างไร</strong><br>จากการหางาน Intern ใน Google ครับ<br><br><strong>ช่วงเวลาในการฝึกงาน</strong><br>4 เดือน<br><br><strong>ตำแหน่งที่สมัคร</strong><br>Programmer (Game / Web / Mobile App)<br><br><strong>เครื่องมือที่นักศึกษามีความเชี่ยวชาญที่สุด เช่น ภาษาในการเขียนโปรแกรม หรือซอฟท์แวร์สำหรับงานกราฟิก</strong><br>เรียงจากมากไปน้อยประมาณนี้ครับ C#/Visual Studio Code, Unity(2D&amp;3D), Blender, Figma, Krita<br><br><strong>นักศึกษารู้หรือไม่ว่างานหลักของ บริษัทโปรเกมมิ่งคืออะไร  และคาดหวังอะไรจากการฝึกงานกับเรา</strong><br>- บริษัทโปรเกมมิ่ง เน้นการพัฒนา Software และแบ่งปันความรู้การใช้งานโปรแกรมต่างๆ ครับ ส่วนงานหลักคือการพัฒนาเกมในหลายรูปแบบและ Platforms ให้กับลูกค้าครับ  - ผมคาดหวังว่าจะได้รับประสบการณ์การทำงานที่ดีและเข้มข้น ที่เกี่ยวข้องกับการพัฒนาเกมในทุกด้าน เพื่อนำไปต่อยอดและประยุกต์ สำหรับการสร้างเกมที่มีความซับซ้อนมากยิ่งขึ้นในอนาคตครับ<br><br><strong>ลิงค์สำหรับดาวน์โหลดหรือเปิดดู resume</strong><br>https://canva.link/hg7fhi632xsup93<br><br><strong>ลิงค์สำหรับดาวน์โหลดหรือเปิดดู Portfolio</strong><br>https://linktr.ee/Eureka<br><br><strong>เฉพาะการสมัครฝึกงานด้านการพัฒนาซอฟท์แวร์ ทางบริษัทขอดูตัวอย่าง source code โดยให้นักศึกษากรอกลิงค์ไปยัง repository ที่เก็บ source code หรือโปรเจคตัวอย่าง</strong><br>https://github.com/65110220<br><br><strong>บริษัทมีนโยบายให้ผลตอบแทนนักศึกษาฝึกงานหากพิจารณาเห็นว่านักศึกษาทำผลงานได้ดี แต่ไม่มีนโยบายจ่ายเบี้ยเลี้ยงให้กับนักศึกษาฝึกงาน</strong><br>รับทราบ<br><br><strong>ที่บริษัทเป็นการทำงานแบบ work onsite 100% ก่อนสมัครรบกวนนักศึกษาพิจารณาการเดินทางก่อนว่าสะดวกหรือไม่</strong><br>รับทราบ<br><br></span>";

async function main(): Promise<void> {
  const log = pino({ level: "info", base: { service: "sage-evaluate-sample" } });
  const config = loadConfig();

  const candidate = parseCandidateDescription(SAMPLE_TASK_NAME, SAMPLE_DESCRIPTION_HTML);

  console.log("=== Parsed candidate fields ===");
  console.log({
    name: candidate.name,
    email: candidate.email,
    position: candidate.position,
    period: candidate.period,
    tools: candidate.tools,
    source: candidate.source,
    resumeUrl: candidate.resumeUrl,
    portfolioUrl: candidate.portfolioUrl,
    repoUrl: candidate.repoUrl,
  });
  if (candidate.missingFields.length > 0) {
    console.log("Missing fields:", candidate.missingFields);
  }
  if (candidate.warnings.length > 0) {
    console.log("Parser warnings:");
    for (const w of candidate.warnings) console.log(`  - ${w}`);
  }

  const provider = config.copilot.providerBaseUrl || "(GitHub Copilot API)";
  console.log(`\n=== Running evaluation (provider: ${provider}, model: ${config.copilot.model}) ===`);
  console.log("This typically takes 30s-5min — the agent fetches the GitHub profile and resume itself...\n");

  const startedAt = Date.now();
  const result = await runTraineeEvaluation(config, candidate, SAMPLE_DESCRIPTION_HTML, log);
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);

  console.log("=== Result ===");
  console.log(`Score:     ${result.score}/100`);
  console.log(`Priority:  ${scoreToPriority(result.score)}`);
  console.log(`Elapsed:   ${elapsedSec}s`);
  console.log(`Rationale:\n${result.rationale}`);
}

main().catch((err) => {
  console.error("Evaluation failed:", err);
  process.exit(1);
});
