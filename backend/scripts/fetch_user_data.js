import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { scrapeUserFilmsList, closeBrowserSession } from 'letterboxd-scraper-engine';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const USERNAME = process.argv[2] || 'bcaglaraydin';

async function main() {
  console.log(`=======================================================`);
  console.log(`Fetching films and ratings for Letterboxd user: ${USERNAME}`);
  console.log(`=======================================================`);

  const startTime = Date.now();

  try {
    const films = await scrapeUserFilmsList(USERNAME);
    const duration = ((Date.now() - startTime) / 1000).toFixed(2);

    console.log(`\nSuccessfully fetched ${films.length} films in ${duration}s!`);

    // Normalize titles (strip Letterboxd image alt prefix 'Poster for ')
    const cleanedFilms = films.map((f) => ({
      title: (f.title || f.slug).replace(/^Poster for\s+/i, '').trim(),
      slug: f.slug,
      userRating: f.userRating ?? null,
    }));

    const ratedFilms = cleanedFilms.filter((f) => f.userRating !== null);
    const totalScore = ratedFilms.reduce((sum, f) => sum + f.userRating, 0);
    const averageRating =
      ratedFilms.length > 0 ? +(totalScore / ratedFilms.length).toFixed(2) : null;

    const outputData = {
      username: USERNAME,
      fetchedAt: new Date().toISOString(),
      totalFilms: cleanedFilms.length,
      ratedFilmsCount: ratedFilms.length,
      averageRating,
      films: cleanedFilms,
    };

    const backendDataDir = path.resolve(__dirname, '../data');
    if (!fs.existsSync(backendDataDir)) {
      fs.mkdirSync(backendDataDir, { recursive: true });
    }

    const outputPath = path.join(backendDataDir, `${USERNAME}_films.json`);
    fs.writeFileSync(outputPath, JSON.stringify(outputData, null, 2), 'utf-8');

    console.log(`\nFile successfully saved:`);
    console.log(`  - ${outputPath}`);

    console.log(`\nSummary:`);
    console.log(`  Total Films:    ${cleanedFilms.length}`);
    console.log(`  Rated Films:    ${ratedFilms.length}`);
    console.log(`  Average Rating: ${averageRating} / 5.0`);
  } catch (error) {
    console.error(`\nFailed to scrape films for ${USERNAME}:`, error);
    process.exitCode = 1;
  } finally {
    await closeBrowserSession();
  }
}

main();
