/**
 * Upload the course banners in scripts/assets/course-banners as the covers of the courses with
 * those references (pf.png -> course PF). The covers show on the website cards, course pages and
 * in the LMS. Sources (HTML) are in scripts/assets/course-banners/source; to change a banner,
 * edit its HTML and render it at 1600x900, e.g. with headless Chrome:
 *   chrome --headless=new --hide-scrollbars --window-size=1600,900 --screenshot=pf.png source/pf.html
 *
 *   node scripts/upload_course_banners.js
 */
require("dotenv").config({ quiet: true });
const fs = require("fs");
const path = require("path");
const prisma = require("../src/config/db");
const coverService = require("../src/services/courseCover.service");

const DIR = path.join(__dirname, "assets", "course-banners");

(async () => {
  for (const file of fs.readdirSync(DIR).filter((f) => /\.(png|jpe?g|webp)$/i.test(f))) {
    const code = path.parse(file).name.toUpperCase();
    const course = await prisma.course.findUnique({ where: { courseCode: code }, select: { courseId: true, courseName: true } });
    if (!course) {
      console.log(`${file}: no course with reference ${code}, skipped`);
      continue;
    }
    const buffer = fs.readFileSync(path.join(DIR, file));
    const result = await coverService.uploadCourseCover(course.courseId, { buffer, originalname: file });
    console.log(`${file}: cover of ${course.courseName} (${code}) -> ${result.coverImageKey}`);
  }
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
