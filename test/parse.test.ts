import { describe, expect, it } from "vitest";
import {
  classifyResumeUrl,
  decodeHtmlEntities,
  isGitHubUrl,
  parseCandidateDescription,
  parseQaPairs,
  scoreToPriority,
} from "../src/trainee/parse";

// Real captured task description_html from the Plan payload (Thai Google Form).
const SAMPLE_DESCRIPTION_HTML = `<span><strong>ชื่อ-นามสกุล</strong><br>Tawin Moonkongsri<br><br><strong>อีเมล</strong><br>tothemoon499@gmail.com<br><br><strong>นักศึกษารู้จักบริษัทโปรเกมมิ่งได้อย่างไร</strong><br>จากการหางาน Intern ใน Google ครับ<br><br><strong>ช่วงเวลาในการฝึกงาน</strong><br>4 เดือน<br><br><strong>ตำแหน่งที่สมัคร</strong><br>Programmer (Game / Web / Mobile App)<br><br><strong>เครื่องมือที่นักศึกษามีความเชี่ยวชาญที่สุด เช่น ภาษาในการเขียนโปรแกรม หรือซอฟท์แวร์สำหรับงานกราฟิก</strong><br>เรียงจากมากไปน้อยประมาณนี้ครับ C#/Visual Studio Code, Unity(2D&amp;3D), Blender, Figma, Krita<br><br><strong>นักศึกษารู้หรือไม่ว่างานหลักของ บริษัทโปรเกมมิ่งคืออะไร  และคาดหวังอะไรจากการฝึกงานกับเรา</strong><br>- บริษัทโปรเกมมิ่ง เน้นการพัฒนา Software และแบ่งปันความรู้การใช้งานโปรแกรมต่างๆ ครับ ส่วนงานหลักคือการพัฒนาเกมในหลายรูปแบบและ Platforms ให้กับลูกค้าครับ  - ผมคาดหวังว่าจะได้รับประสบการณ์การทำงานที่ดีและเข้มข้น ที่เกี่ยวข้องกับการพัฒนาเกมในทุกด้าน เพื่อนำไปต่อยอดและประยุกต์ สำหรับการสร้างเกมที่มีความซับซ้อนมากยิ่งขึ้นในอนาคตครับ<br><br><strong>ลิงค์สำหรับดาวน์โหลดหรือเปิดดู resume</strong><br>https://canva.link/hg7fhi632xsup93<br><br><strong>ลิงค์สำหรับดาวน์โหลดหรือเปิดดู Portfolio</strong><br>https://linktr.ee/Eureka<br><br><strong>เฉพาะการสมัครฝึกงานด้านการพัฒนาซอฟท์แวร์ ทางบริษัทขอดูตัวอย่าง source code โดยให้นักศึกษากรอกลิงค์ไปยัง repository ที่เก็บ source code หรือโปรเจคตัวอย่าง</strong><br>https://github.com/65110220<br><br><strong>บริษัทมีนโยบายให้ผลตอบแทนนักศึกษาฝึกงานหากพิจารณาเห็นว่านักศึกษาทำผลงานได้ดี แต่ไม่มีนโยบายจ่ายเบี้ยเลี้ยงให้กับนักศึกษาฝึกงาน</strong><br>รับทราบ<br><br><strong>ที่บริษัทเป็นการทำงานแบบ work onsite 100% ก่อนสมัครรบกวนนักศึกษาพิจารณาการเดินทางก่อนว่าสะดวกหรือไม่</strong><br>รับทราบ<br><br></span>`;

describe("parseCandidateDescription", () => {
  it("extracts all fields from the real sample payload", () => {
    const c = parseCandidateDescription("Trainee - Tawin Moonkongsri", SAMPLE_DESCRIPTION_HTML);
    expect(c.name).toBe("Tawin Moonkongsri");
    expect(c.email).toBe("tothemoon499@gmail.com");
    expect(c.position).toBe("Programmer (Game / Web / Mobile App)");
    expect(c.period).toBe("4 เดือน");
    expect(c.tools).toContain("C#");
    expect(c.tools).toContain("Unity(2D&3D)"); // entity decoded
    expect(c.resumeUrl).toBe("https://canva.link/hg7fhi632xsup93");
    expect(c.portfolioUrl).toBe("https://linktr.ee/Eureka");
    expect(c.repoUrl).toBe("https://github.com/65110220");
    expect(c.missingFields).toEqual([]);
    // canva.link is not PDF/Drive — the agent must be warned.
    expect(c.warnings.some((w) => w.includes("resume"))).toBe(true);
    expect(c.warnings.some((w) => w.includes("github"))).toBe(false);
  });

  it("falls back to the task name when the name field is missing", () => {
    const c = parseCandidateDescription("Trainee - Jane Doe", "<span></span>");
    expect(c.name).toBe("Jane Doe");
    expect(c.missingFields.length).toBeGreaterThan(0);
  });

  it("never throws on empty or malformed HTML", () => {
    expect(() => parseCandidateDescription("Trainee - X", "")).not.toThrow();
    expect(() => parseCandidateDescription("", "<strong>unclosed")).not.toThrow();
  });

  it("handles title whitespace variance (double space in the awareness title)", () => {
    const html =
      "<strong>นักศึกษารู้หรือไม่ว่างานหลักของ บริษัทโปรเกมมิ่งคืออะไร  และคาดหวังอะไรจากการฝึกงานกับเรา</strong><br>คำตอบ<br><br>";
    const pairs = parseQaPairs(html);
    expect(pairs).toHaveLength(1);
    const c = parseCandidateDescription("Trainee - X", html);
    expect(c.awareness).toBe("คำตอบ");
  });
});

describe("url classification", () => {
  it("accepts PDFs and Google Drive links", () => {
    expect(classifyResumeUrl("https://example.com/cv.pdf").supported).toBe(true);
    expect(classifyResumeUrl("https://drive.google.com/file/d/abc/view").supported).toBe(true);
    expect(classifyResumeUrl("https://docs.google.com/document/d/abc/edit").supported).toBe(true);
  });

  it("flags unsupported resume links", () => {
    expect(classifyResumeUrl("https://canva.link/xyz").supported).toBe(false);
    expect(classifyResumeUrl("not-a-url").supported).toBe(false);
    expect(classifyResumeUrl("").supported).toBe(false);
  });

  it("recognizes github URLs", () => {
    expect(isGitHubUrl("https://github.com/65110220")).toBe(true);
    expect(isGitHubUrl("https://www.github.com/x")).toBe(true);
    expect(isGitHubUrl("https://gitlab.com/x")).toBe(false);
    expect(isGitHubUrl("junk")).toBe(false);
  });
});

describe("scoreToPriority", () => {
  it("bands scores per PRD FR-21", () => {
    expect(scoreToPriority(0)).toBe("low");
    expect(scoreToPriority(39)).toBe("low");
    expect(scoreToPriority(40)).toBe("medium");
    expect(scoreToPriority(69)).toBe("medium");
    expect(scoreToPriority(70)).toBe("high");
    expect(scoreToPriority(84)).toBe("high");
    expect(scoreToPriority(85)).toBe("urgent");
    expect(scoreToPriority(100)).toBe("urgent");
  });
});

describe("decodeHtmlEntities", () => {
  it("decodes common entities", () => {
    expect(decodeHtmlEntities("Unity(2D&amp;3D) &lt;ok&gt;")).toBe("Unity(2D&3D) <ok>");
  });
});
