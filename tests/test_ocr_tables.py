import unittest

import numpy as np

from scripts.ocr_tables import cell_images


class CellImagesTests(unittest.TestCase):
    def test_keeps_two_close_lines_of_one_school_cell(self):
        image = np.full((88, 220, 3), 255, dtype=np.uint8)
        # Two rows of print whose ink bands have only eight empty pixels between them.
        for left in range(20, 100, 10):
            image[12:36, left:left + 4] = 0
            image[44:68, left:left + 4] = 0

        crops = cell_images(image, (0, 0, 220, 88), row_height=45)

        self.assertEqual(len(crops), 2)
        self.assertTrue(all((crop == 0).any() for crop in crops))


if __name__ == "__main__":
    unittest.main()
