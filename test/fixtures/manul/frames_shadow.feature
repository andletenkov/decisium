@url:http://127.0.0.1:4791/shadowframe.html
Feature: A cross-site frame inside a shadow root

  Scenario: Read and click inside it
    Then I should see "Cross origin text"
    When I click "Cross button"
    Then I should see "cross clicked"
