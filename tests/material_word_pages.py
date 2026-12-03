import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
import word_pages


class WordPageTests(unittest.TestCase):
    def test_non_document_does_not_start_word(self):
        with patch.object(word_pages, "_word_path") as locate:
            self.assertIsNone(word_pages.native_page_count(Path("readme.txt")))
            locate.assert_not_called()

    @unittest.skipUnless(os.name == "nt", "Windows process ownership")
    def test_unavailable_word_and_timeout_return_no_estimate(self):
        with tempfile.TemporaryDirectory() as tmp:
            doc = Path(tmp) / "测试.docx"
            doc.write_bytes(b"test")
            with patch.object(word_pages, "_word_path", return_value=None):
                self.assertIsNone(word_pages.native_page_count(doc))
            with (patch.object(word_pages, "_word_path", return_value=Path(tmp) / "WINWORD.EXE"),
                  patch.object(word_pages.subprocess, "Popen") as popen,
                  patch.object(word_pages, "_powershell", side_effect=subprocess.TimeoutExpired("probe", 1))):
                private = popen.return_value.__enter__.return_value
                private.wait.side_effect = subprocess.TimeoutExpired("private-word", 3)
                self.assertIsNone(word_pages.native_page_count(doc))
                private.kill.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()
